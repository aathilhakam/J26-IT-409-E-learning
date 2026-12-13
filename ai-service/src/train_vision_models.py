"""Train and verify the C3 ResNet18 validation experiments."""

from __future__ import annotations

import argparse
import io
import json
import os
import random
import time
from pathlib import Path

os.environ.setdefault("CUBLAS_WORKSPACE_CONFIG", ":4096:8")

import numpy as np
import PIL
import torch
import torchvision
from torch import nn
from torch.nn import functional as F
from torch.utils.data import DataLoader
from torchvision.models import (EfficientNet_B0_Weights, ResNet18_Weights, efficientnet_b0,
                                resnet18, MobileNet_V3_Large_Weights, mobilenet_v3_large)
from sklearn.metrics import f1_score, cohen_kappa_score

from image_data import ACTIVITY_FACTORS, IMAGE_SIZE, PROJECT_ROOT, ArtworkPreprocessor, SmartPlayImageDataset
from train_baselines import digest, metrics

AI_ROOT = PROJECT_ROOT / "ai-service"
WEIGHTS = ResNet18_Weights.IMAGENET1K_V1
SEEDS = (42, 123, 2026)
COUNTS = {
    "creative_coloring": (129, 27),
    "creative_drawing": (64, 13),
    "picture_completion": (84, 19),
}
RECIPES = (
    dict(head="linear", dropout=0.0, rotation=0, head_lr=0.001, backbone_lr=0.00005),
    dict(head="mlp", dropout=0.2, rotation=0, head_lr=0.001, backbone_lr=0.00005),
    dict(head="mlp", dropout=0.4, rotation=5, head_lr=0.0007, backbone_lr=0.0001),
)
EPOCH_LIMITS = {"frozen": 30, "fine_tuned": 40}
PATIENCE = 7
DEVICE = torch.device("cuda")
PREPROCESSING = {
    "backbone": "resnet18",
    "size": IMAGE_SIZE,
    "exif_transpose": True,
    "mode": "RGB",
    "resize": "aspect-preserving Lanczos, centered on white",
    "mean": list(WEIGHTS.transforms().mean),
    "std": list(WEIGHTS.transforms().std),
    "inference_rotation_degrees": 0,
}


class ResNetRegressor(nn.Module):
    def __init__(self, recipe, pretrained=None, means=None):
        super().__init__()
        self.backbone = resnet18(weights=None)
        if pretrained is not None:
            self.backbone.load_state_dict(pretrained, strict=True)
        self.backbone.fc = nn.Identity()
        output = nn.Linear(512 if recipe["head"] == "linear" else 128, 4)
        self.head = output if recipe["head"] == "linear" else nn.Sequential(
            nn.Linear(512, 128), nn.ReLU(), nn.Dropout(recipe["dropout"]), output
        )
        if means is not None:
            nn.init.normal_(output.weight, std=0.001)
            with torch.no_grad():
                output.bias.copy_(torch.logit(((means - 1) / 3).clamp(0.01, 0.99)))

    def configure_stage(self, stage):
        self.backbone.eval().requires_grad_(False)
        self.backbone.layer4.requires_grad_(stage == "fine_tuned")

    def stem(self, x):
        b = self.backbone
        x = b.maxpool(b.relu(b.bn1(b.conv1(x))))
        return b.layer3(b.layer2(b.layer1(x)))

    def pool(self, x):
        return self.backbone.avgpool(self.backbone.layer4(x)).flatten(1)

    def predict_scores(self, x):
        return 1 + 3 * torch.sigmoid(self.head(x).float())

    def forward(self, x):
        return self.predict_scores(self.pool(self.stem(x)))


def seed_all(seed):
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    torch.cuda.manual_seed_all(seed)


def amp(enabled):
    return torch.autocast(device_type="cuda", dtype=torch.float16, enabled=enabled)


def cpu_state(module):
    return {name: tensor.detach().cpu().clone() for name, tensor in module.state_dict().items()}


def get_pretrained():
    state = WEIGHTS.get_state_dict(progress=True, check_hash=True)
    filename = WEIGHTS.url.rsplit("/", 1)[1]
    sha = digest(Path(torch.hub.get_dir()) / "checkpoints" / filename)
    if not sha.startswith(filename.split("-")[-1].split(".")[0]):
        raise RuntimeError("Official ResNet18 weight file failed SHA-256 verification")
    return state, {"enum": str(WEIGHTS), "url": WEIGHTS.url, "sha256": sha}


@torch.no_grad()
def cache_features(model, dataset, batch_size, mixed_precision):
    """Cache the fixed stem and pooled embeddings for one deterministic view."""
    model.eval()
    stems, vectors, targets = [], [], []
    for batch in DataLoader(dataset, batch_size=batch_size, num_workers=0):
        with amp(mixed_precision):
            stem = model.stem(batch["image"].to(DEVICE))
            vector = model.pool(stem)
        stems.append(stem)
        vectors.append(vector)
        targets.append(batch["target"].to(DEVICE, dtype=torch.float32))
    return torch.cat(stems), torch.cat(vectors), torch.cat(targets)


def predict_cached(model, features, size, stage, mixed_precision):
    with torch.no_grad(), amp(mixed_precision):
        return torch.cat([
            model.predict_scores(model.pool(batch) if stage == "fine_tuned" else batch)
            for batch in features.split(size)
        ])


def fit_stage(model, recipe, stage, train_views, validation, batch_size, seed, mixed_precision):
    model.configure_stage(stage)
    fine = stage == "fine_tuned"
    groups = [{"params": list(model.head.parameters()), "lr": recipe["head_lr"]}]
    if fine:
        groups.append({"params": list(model.backbone.layer4.parameters()), "lr": recipe["backbone_lr"]})
    optimizer = torch.optim.AdamW(groups, weight_decay=0.0001)
    scheduler = torch.optim.lr_scheduler.ReduceLROnPlateau(
        optimizer, factor=0.5, patience=3, threshold=0.0001, threshold_mode="abs"
    )
    scaler = torch.amp.GradScaler("cuda", enabled=mixed_precision, init_scale=1024)
    parameters = [p for p in model.parameters() if p.requires_grad]
    generator = torch.Generator().manual_seed(seed + int(fine))
    feature_index = 0 if fine else 1
    val_features, val_targets = validation[feature_index], validation[2]
    history, best, stale = [], None, 0

    for epoch in range(1, EPOCH_LIMITS[stage] + 1):
        model.head.train()
        features = train_views[(epoch - 1) % len(train_views)][feature_index]
        targets = train_views[0][2]
        loss_sum = torch.zeros((), device=DEVICE)
        for indices in torch.randperm(len(targets), generator=generator).split(batch_size):
            optimizer.zero_grad(set_to_none=True)
            indices = indices.to(DEVICE)
            inputs, labels = features[indices], targets[indices]
            with amp(mixed_precision):
                predicted = model.predict_scores(model.pool(inputs) if fine else inputs)
                loss = F.smooth_l1_loss(predicted, labels)
            scaler.scale(loss).backward()
            scaler.unscale_(optimizer)
            nn.utils.clip_grad_norm_(parameters, 1.0, error_if_nonfinite=not mixed_precision)
            scaler.step(optimizer)
            scaler.update()
            loss_sum += loss.detach() * len(indices)
        model.head.eval()
        predictions = predict_cached(model, val_features, batch_size, stage, mixed_precision)
        mae = (predictions - val_targets).abs().mean().item()
        train_loss = loss_sum.item() / len(targets)
        val_loss = F.smooth_l1_loss(predictions, val_targets).item()
        if not np.isfinite([mae, train_loss, val_loss]).all():
            raise FloatingPointError(f"Nonfinite {stage} loss at epoch {epoch}")
        history.append({
            "epoch": epoch, "train_loss": train_loss, "validation_loss": val_loss,
            "validation_mae": mae, "learning_rates": [g["lr"] for g in optimizer.param_groups],
        })
        scheduler.step(mae)
        if best is None or mae < best["selection_mae"]:
            best = {"best_epoch": epoch, "selection_mae": mae, "head": cpu_state(model.head)}
            if fine:
                best["layer4"] = cpu_state(model.backbone.layer4)
            stale = 0
        else:
            stale += 1
        if stale == PATIENCE:
            break

    model.head.load_state_dict(best.pop("head"))
    if fine:
        model.backbone.layer4.load_state_dict(best.pop("layer4"))
    best["history"] = history
    return best


@torch.no_grad()
def assess(model, cached, factors, batch_size, stage, mixed_precision):
    model.eval()
    predictions = predict_cached(
        model, cached[0 if stage == "fine_tuned" else 1], batch_size, stage, mixed_precision
    ).cpu().numpy().astype(float)
    return metrics(cached[2].cpu().numpy().astype(float), predictions, factors), predictions


def run_recipe(pretrained, recipe, stage_plan, views, val_cache, factors, seed, batch_size, mixed_precision):
    seed_all(seed)
    model = ResNetRegressor(recipe, pretrained, views[0][2].mean(0).cpu()).to(DEVICE)
    stages, states = {}, {}
    for stage in stage_plan:
        start = time.perf_counter()
        result = fit_stage(model, recipe, stage, views, val_cache, batch_size, seed, mixed_precision)
        result["validation"], predictions = assess(model, val_cache, factors, batch_size, stage, mixed_precision)
        result["training"], _ = assess(model, views[0], factors, batch_size, stage, mixed_precision)
        result["validation_predictions"] = predictions.tolist()
        result["duration_seconds"] = time.perf_counter() - start
        stages[stage] = result
        states[stage] = {"head": cpu_state(model.head), "layer4": cpu_state(model.backbone.layer4)}
        print(
            f"  seed {seed} {recipe['head']} dropout={recipe['dropout']} rotation={recipe['rotation']}"
            f" {stage}: epoch {result['best_epoch']}/{len(result['history'])}, "
            f"validation MAE {result['validation']['overall']['mae']:.4f}", flush=True
        )
    return stages, states


def load_checkpoint(source):
    content = torch.load(source, map_location="cpu", weights_only=True)
    if content["architecture"] != "resnet18":
        raise ValueError("Unsupported checkpoint architecture")
    model = ResNetRegressor(content["recipe"])
    model.load_state_dict(content["model_state"], strict=True)
    return model.eval(), content


def smoke_test(pretrained, batch_size, mixed_precision):
    activity = "creative_coloring"
    dataset = open_split(activity, "train")
    batch = next(iter(DataLoader(dataset, batch_size=batch_size, num_workers=0)))
    x, y = batch["image"].to(DEVICE), batch["target"].to(DEVICE, dtype=torch.float32)
    assert x.shape[1:] == (3, 224, 224) and y.shape[1:] == (4,)
    expected = [int(dataset.rows[0][factor]) for factor in ACTIVITY_FACTORS[activity]]
    assert y[0].tolist() == expected and dataset.factors == ACTIVITY_FACTORS[activity]
    for recipe in RECIPES[:2]:
        model = ResNetRegressor(recipe, pretrained, y.mean(0).cpu()).to(DEVICE)
        assert torch.equal(model.backbone.conv1.weight.cpu(), pretrained["conv1.weight"])
        for stage in EPOCH_LIMITS:
            model.configure_stage(stage)
            model.head.train()
            before = cpu_state(model.backbone.bn1)
            final_bn_before = cpu_state(model.backbone.layer4[0].bn1)
            optimizer = torch.optim.AdamW([p for p in model.parameters() if p.requires_grad])
            scaler = torch.amp.GradScaler("cuda", enabled=mixed_precision, init_scale=1024)
            with amp(mixed_precision):
                prediction = model(x)
                loss = F.smooth_l1_loss(prediction, y)
            scaler.scale(loss).backward()
            scaler.unscale_(optimizer)
            assert prediction.shape == y.shape and torch.isfinite(loss)
            assert all(p.grad is not None and torch.isfinite(p.grad).all() for p in model.head.parameters())
            assert any(p.grad is not None and torch.count_nonzero(p.grad) for p in model.head.parameters())
            assert all(
                p.requires_grad == (stage == "fine_tuned" and name.startswith("layer4."))
                for name, p in model.backbone.named_parameters()
            )
            assert (model.backbone.layer4[0].conv1.weight.grad is not None) == (stage == "fine_tuned")
            assert model.backbone.conv1.weight.grad is None
            scaler.step(optimizer)
            scaler.update()
            assert torch.equal(before["running_mean"], model.backbone.bn1.running_mean.cpu())
            assert torch.equal(final_bn_before["running_var"], model.backbone.layer4[0].bn1.running_var.cpu())
            assert all(not m.training for m in model.backbone.modules() if isinstance(m, nn.BatchNorm2d))
            optimizer.zero_grad(set_to_none=True)
        memory = io.BytesIO()
        torch.save({"architecture": "resnet18", "recipe": recipe, "model_state": cpu_state(model)}, memory)
        memory.seek(0)
        restored, _ = load_checkpoint(memory)
        with torch.no_grad(), amp(mixed_precision):
            torch.testing.assert_close(restored.to(DEVICE)(x), model.eval()(x))
    print("CUDA training smoke test passed for both heads and stages", flush=True)


def open_split(activity, split, rotation=0, seed=42):
    if split not in {"train", "val"}:
        raise ValueError("This experiment accepts train and validation splits only")
    return SmartPlayImageDataset(
        AI_ROOT / "data" / "splits" / activity / f"{split}.csv",
        activity, rotation_degrees=rotation, seed=seed,
    )


def compare_loaded(model, dataset, expected, batch_size, mixed_precision):
    with torch.no_grad(), amp(mixed_precision):
        predictions = torch.cat([
            model(batch["image"].to(DEVICE)).cpu()
            for batch in DataLoader(dataset, batch_size=batch_size, num_workers=0)
        ])
    assert torch.isfinite(predictions).all() and ((predictions >= 1) & (predictions <= 4)).all()
    torch.testing.assert_close(predictions, torch.tensor(expected, dtype=torch.float32), atol=0.002, rtol=0)
    return predictions.numpy().astype(float)


def run_activity(activity, pretrained, weight_record, baselines, batch_size, mixed_precision):
    start = time.perf_counter()
    torch.cuda.reset_peak_memory_stats()
    train, val = open_split(activity, "train"), open_split(activity, "val")
    assert (len(train), len(val)) == COUNTS[activity]
    assert not ({row["student_id"] for row in train.rows} & {row["student_id"] for row in val.rows})
    baseline = baselines["activities"][activity]
    fingers = {}
    for dataset in (train, val):
        relative_csv = dataset.split_csv.relative_to(PROJECT_ROOT)
        fingers[relative_csv.as_posix()] = baselines["source_sha256"][str(relative_csv)]
        for row in dataset.rows:
            path = row["image_path"]
            fingers[path] = baselines["source_sha256"][path]
    assert all(digest(PROJECT_ROOT / path) == sha for path, sha in fingers.items())
    baseline_rows = baseline["validation_predictions"]
    targets = np.array([[int(row[f]) for f in val.factors] for row in val.rows])
    assert [row["image_id"] for row in baseline_rows] == [row["image_id"] for row in val.rows]
    np.testing.assert_array_equal(targets, [row["target"] for row in baseline_rows])

    encoder = ResNetRegressor(RECIPES[0], pretrained).to(DEVICE)
    train_cache = cache_features(encoder, train, batch_size, mixed_precision)
    val_cache = cache_features(encoder, val, batch_size, mixed_precision)

    def views(recipe, seed):
        result = [train_cache]
        if recipe["rotation"]:
            augmented = open_split(activity, "train", recipe["rotation"], seed)
            for epoch in range(2):
                augmented.set_epoch(epoch)
                result.append(cache_features(encoder, augmented, batch_size, mixed_precision))
        return result

    experiments, best, best_frozen = [], None, None
    for recipe in RECIPES:
        stages, states = run_recipe(
            pretrained, recipe, EPOCH_LIMITS, views(recipe, SEEDS[0]), val_cache,
            train.factors, SEEDS[0], batch_size, mixed_precision,
        )
        experiments.append({"recipe": recipe, "seed": SEEDS[0], "stages": stages})
        for stage, result in stages.items():
            rank = (result["validation"]["overall"]["mae"], stage != "frozen", recipe["head"] != "linear")
            candidate = (rank, recipe, stage, result, states[stage])
            if best is None or rank < best[0]:
                best = candidate
            if stage == "frozen" and (best_frozen is None or rank < best_frozen[0]):
                best_frozen = candidate

    _, recipe, stage, primary, state = best
    print(f"  selected {recipe['head']} {stage} for {activity}", flush=True)
    repeats = {}
    for seed in SEEDS[1:]:
        plan = ("frozen", "fine_tuned") if stage == "fine_tuned" else ("frozen",)
        repeats[str(seed)], _ = run_recipe(
            pretrained, recipe, plan, views(recipe, seed), val_cache,
            train.factors, seed, batch_size, mixed_precision,
        )
    model = ResNetRegressor(recipe, pretrained)
    model.head.load_state_dict(state["head"])
    model.backbone.layer4.load_state_dict(state["layer4"])
    model_path = AI_ROOT / "models" / f"{activity}_resnet18.pt"
    checkpoint = {
        "architecture": "resnet18", "recipe": recipe, "activity": activity,
        "factor_order": list(train.factors), "score_range": [1, 4],
        "output_transform": "1 + 3 * sigmoid", "pretrained": weight_record,
        "preprocessing": PREPROCESSING, "stage": stage, "seed": SEEDS[0],
        "best_epoch": primary["best_epoch"], "validation_metrics": primary["validation"],
        "model_state": cpu_state(model),
        "best_frozen": {
            "recipe": best_frozen[1], "best_epoch": best_frozen[3]["best_epoch"],
            "validation_metrics": best_frozen[3]["validation"],
            "head_state": best_frozen[4]["head"],
            "layer4_state": best_frozen[4]["layer4"] if stage == "fine_tuned" else None,
        },
    }
    torch.save(checkpoint, model_path)
    restored, _ = load_checkpoint(model_path)
    full_predictions = compare_loaded(
        restored.to(DEVICE), val, primary["validation_predictions"], batch_size, mixed_precision
    )
    per_seed = {str(SEEDS[0]): primary["validation"]["overall"]}
    per_seed.update({seed: stages[stage]["validation"]["overall"] for seed, stages in repeats.items()})
    stability = {}
    for metric in ("mae", "rmse"):
        values = [entry[metric] for entry in per_seed.values()]
        stability[metric] = {"mean": float(np.mean(values)), "sample_std": float(np.std(values, ddof=1))}

    assert all(digest(PROJECT_ROOT / path) == sha for path, sha in fingers.items())
    means = train_cache[2].mean(0).cpu().numpy()
    pred = np.array(primary["validation_predictions"])
    return {
        "training_samples": len(train), "validation_samples": len(val),
        "factor_order": list(train.factors), "training_means": means.tolist(),
        "source_sha256": fingers, "experiments_seed_42": experiments,
        "selected_recipe": recipe, "selected_stage": stage, "primary": primary,
        "stability_runs": repeats, "per_seed_overall": per_seed, "stability": stability,
        "best_frozen": {key: checkpoint["best_frozen"][key] for key in ("recipe", "best_epoch", "validation_metrics")},
        "baseline_comparison": {key: baseline[key] for key in ("mean_predictor", "random_forest")},
        "validation_targets": targets.tolist(), "validation_image_ids": [row["image_id"] for row in val.rows],
        "prediction_distribution": {
            factor: {
                "mean": float(pred[:, i].mean()), "std": float(pred[:, i].std()),
                "min": float(pred[:, i].min()), "max": float(pred[:, i].max()),
                "target_std": float(targets[:, i].std()),
                "mae_from_training_mean": float(np.abs(pred[:, i] - means[i]).mean()),
            } for i, factor in enumerate(train.factors)
        },
        "reloaded_full_image_metrics": metrics(targets, full_predictions, train.factors),
        "max_reload_prediction_delta": float(np.abs(full_predictions - pred).max()),
        "model_path": model_path.relative_to(PROJECT_ROOT).as_posix(),
        "peak_allocated_mib": torch.cuda.max_memory_allocated() / 2**20,
        "peak_reserved_mib": torch.cuda.max_memory_reserved() / 2**20,
        "duration_seconds": time.perf_counter() - start,
    }


EFFICIENTNET_RECIPES = (
    {"name": "linear_no_aug", "head": "linear", "hidden": 0, "dropout": 0.0, "rotation": 0, "head_lr": 0.001, "backbone_lr": 0.00005, "weight_decay": 0.0001, "beta": 1.0, "stages": ("frozen", "last_stage")},
    {"name": "mlp128_dropout02_no_aug", "head": "mlp", "hidden": 128, "dropout": 0.2, "rotation": 0, "head_lr": 0.001, "backbone_lr": 0.00005, "weight_decay": 0.0001, "beta": 1.0, "stages": ("frozen", "last_stage")},
    {"name": "mlp128_dropout04_rotation5", "head": "mlp", "hidden": 128, "dropout": 0.4, "rotation": 5, "head_lr": 0.0007, "backbone_lr": 0.0001, "weight_decay": 0.0001, "beta": 1.0, "stages": ("frozen", "last_stage")},
    {"name": "mlp256_dropout03_no_aug", "head": "mlp", "hidden": 256, "dropout": 0.3, "rotation": 0, "head_lr": 0.0007, "backbone_lr": 0.00005, "weight_decay": 0.0003, "beta": 1.0, "stages": ("frozen", "last_stage")},
    {"name": "mlp128_regularized_beta05", "head": "mlp", "hidden": 128, "dropout": 0.2, "rotation": 0, "head_lr": 0.0005, "backbone_lr": 0.00003, "weight_decay": 0.001, "beta": 0.5, "stages": ("frozen", "last_stage")},
    {"name": "mlp128_progressive_deeper", "head": "mlp", "hidden": 128, "dropout": 0.2, "rotation": 0, "head_lr": 0.001, "backbone_lr": 0.00005, "weight_decay": 0.0001, "beta": 1.0, "stages": ("frozen", "last_stage", "two_late_stages")},
)
EFFICIENTNET_STAGE_CUTOFFS = {"frozen": 9, "last_stage": 7, "two_late_stages": 6}
EFFICIENTNET_PREPROCESSING = {
    "backbone": "efficientnet_b0", "size": IMAGE_SIZE, "exif_transpose": True,
    "mode": "RGB", "resize": "aspect-preserving Lanczos, centered on white",
    "mean": list(EfficientNet_B0_Weights.IMAGENET1K_V1.transforms().mean),
    "std": list(EfficientNet_B0_Weights.IMAGENET1K_V1.transforms().std),
    "inference_rotation_degrees": 0,
}


class EfficientNetRegressor(nn.Module):
    """EfficientNet-B0 with a small, unbounded four-score regression head."""
    stage_cutoffs = EFFICIENTNET_STAGE_CUTOFFS
    def __init__(self, recipe, pretrained=None, means=None):
        super().__init__()
        self.backbone = efficientnet_b0(weights=None)
        if pretrained is not None:
            self.backbone.load_state_dict(pretrained, strict=True)
        self.backbone.classifier = nn.Identity()
        out = nn.Linear(recipe["hidden"] or 1280, 4)
        if recipe["hidden"]:
            self.head = nn.Sequential(nn.Linear(1280, recipe["hidden"]), nn.ReLU(), nn.Dropout(recipe["dropout"]), out)
        else:
            self.head = out
        if means is not None:
            nn.init.normal_(out.weight, std=0.001)
            with torch.no_grad():
                out.bias.copy_(means.float())

    def configure_stage(self, stage):
        self.backbone.eval().requires_grad_(False)
        cutoff = self.stage_cutoffs[stage]
        if stage != "frozen":
            for module in list(self.backbone.features.children())[cutoff:]:
                module.requires_grad_(True)
        self.backbone.eval()
        self.head.requires_grad_(True)

    def encode(self, images, stage):
        if stage == "frozen":
            x = self.backbone.features(images)
            return self.backbone.avgpool(x).flatten(1)
        cutoff = self.stage_cutoffs[stage]
        return self.backbone.features[:cutoff](images)

    def predict_encoded(self, encoded, stage):
        if stage == "frozen":
            pooled = encoded
        else:
            cutoff = self.stage_cutoffs[stage]
            x = self.backbone.features[cutoff:](encoded)
            pooled = self.backbone.avgpool(x).flatten(1)
        return self.head(pooled.float())

    def forward(self, images):
        return self.predict_encoded(self.encode(images, "frozen"), "frozen")


def get_efficientnet_pretrained():
    weights = EfficientNet_B0_Weights.IMAGENET1K_V1
    state = weights.get_state_dict(progress=True, check_hash=True)
    filename = weights.url.rsplit("/", 1)[1]
    sha = digest(Path(torch.hub.get_dir()) / "checkpoints" / filename)
    expected = filename.split("-")[-1].split(".")[0]
    if not sha.startswith(expected):
        raise RuntimeError("Official EfficientNet-B0 weight file failed SHA-256 verification")
    return state, {"enum": str(weights), "url": weights.url, "sha256": sha}


@torch.no_grad()
def cache_efficient_features(model, dataset, batch_size, mixed_precision, stage):
    model.eval()
    encoded, targets = [], []
    for batch in DataLoader(dataset, batch_size=batch_size, num_workers=0, pin_memory=True):
        with amp(mixed_precision):
            encoded.append(model.encode(batch["image"].to(DEVICE, non_blocking=True), stage))
        targets.append(batch["target"].to(DEVICE, dtype=torch.float32))
    return torch.cat(encoded), torch.cat(targets)


def efficient_predict_cached(model, cache, stage, batch_size, mixed_precision):
    preds = []
    with torch.no_grad():
        for block in cache[0].split(batch_size):
            with amp(mixed_precision):
                preds.append(model.predict_encoded(block, stage).float().clamp(1, 4))
    return torch.cat(preds)


def fit_efficient_stage(model, recipe, stage, train_views, val_cache, batch_size, seed, mixed_precision):
    model.configure_stage(stage)
    groups = [{"params": list(model.head.parameters()), "lr": recipe["head_lr"]}]
    if stage != "frozen":
        groups.append({"params": [p for p in model.backbone.parameters() if p.requires_grad], "lr": recipe["backbone_lr"]})
    optimizer = torch.optim.AdamW(groups, weight_decay=recipe["weight_decay"])
    scheduler = torch.optim.lr_scheduler.ReduceLROnPlateau(optimizer, factor=0.5, patience=3, threshold=0.0001, threshold_mode="abs")
    scaler = torch.amp.GradScaler("cuda", enabled=mixed_precision, init_scale=1024)
    trainable = [p for p in model.parameters() if p.requires_grad]
    generator = torch.Generator().manual_seed(seed + model.stage_cutoffs[stage])
    history, best, stale = [], None, 0
    val_targets = val_cache[1]
    for epoch in range(1, EPOCH_LIMITS["frozen" if stage == "frozen" else "fine_tuned"] + 1):
        model.backbone.eval()
        model.head.train()
        view = train_views[(epoch - 1) % len(train_views)]
        features, train_targets = view
        loss_sum = torch.zeros((), device=DEVICE)
        for indices in torch.randperm(len(train_targets), generator=generator).split(batch_size):
            indices = indices.to(DEVICE)
            optimizer.zero_grad(set_to_none=True)
            with amp(mixed_precision):
                prediction = model.predict_encoded(features[indices], stage)
                loss = F.smooth_l1_loss(prediction, train_targets[indices], beta=recipe["beta"])
            scaler.scale(loss).backward()
            scaler.unscale_(optimizer)
            nn.utils.clip_grad_norm_(trainable, 1.0, error_if_nonfinite=True)
            scaler.step(optimizer)
            scaler.update()
            loss_sum += loss.detach() * len(indices)
        model.head.eval()
        val_predictions = efficient_predict_cached(model, val_cache, stage, batch_size, mixed_precision)
        mae = (val_predictions - val_targets).abs().mean().item()
        val_loss = F.smooth_l1_loss(val_predictions, val_targets, beta=recipe["beta"]).item()
        train_mae = (efficient_predict_cached(model, train_views[0], stage, batch_size, mixed_precision) - train_views[0][1]).abs().mean().item()
        train_loss = loss_sum.item() / len(train_targets)
        if not np.isfinite([mae, val_loss, train_mae, train_loss]).all():
            raise FloatingPointError(f"Nonfinite EfficientNet {stage} metric at epoch {epoch}")
        history.append({"epoch": epoch, "train_loss": train_loss, "validation_loss": val_loss,
                        "train_mae": train_mae, "validation_mae": mae,
                        "learning_rates": [g["lr"] for g in optimizer.param_groups]})
        scheduler.step(mae)
        if best is None or mae < best["selection_mae"]:
            best = {"best_epoch": epoch, "selection_mae": mae, "model_state": cpu_state(model)}
            stale = 0
        else:
            stale += 1
        if stale >= PATIENCE:
            break
    model.load_state_dict(best["model_state"], strict=True)
    best["history"] = history
    return best


def eff_extra_metrics(targets, predictions):
    error = predictions - targets
    rounded = np.clip(np.rint(predictions), 1, 4)
    return {
        "exact_rounded_score_agreement": float((rounded == targets).mean()),
        "within_0_5_points": float((np.abs(error) <= 0.5).mean()),
        "within_1_0_points": float((np.abs(error) <= 1.0).mean()),
        "prediction_distribution": [{"mean": float(predictions[:, i].mean()), "std": float(predictions[:, i].std()),
                                     "target_mean": float(targets[:, i].mean()), "target_std": float(targets[:, i].std())}
                                    for i in range(targets.shape[1])],
    }


def efficient_recipe_run(pretrained, recipe, stage, train_views, val_cache, factors, seed, batch_size, mixed_precision):
    seed_all(seed)
    means = train_views[0][1].mean(0).cpu()
    model = EfficientNetRegressor(recipe, pretrained, means).to(DEVICE)
    start = time.perf_counter()
    result = fit_efficient_stage(model, recipe, stage, train_views, val_cache, batch_size, seed, mixed_precision)
    result.pop("model_state", None)
    val_pred = efficient_predict_cached(model, val_cache, stage, batch_size, mixed_precision).cpu().numpy().astype(float)
    train_pred = efficient_predict_cached(model, train_views[0], stage, batch_size, mixed_precision).cpu().numpy().astype(float)
    val_target = val_cache[1].cpu().numpy().astype(float)
    train_target = train_views[0][1].cpu().numpy().astype(float)
    result.update({"validation": metrics(val_target, val_pred, factors), "training": metrics(train_target, train_pred, factors),
                   "validation_predictions": val_pred.tolist(), "duration_seconds": time.perf_counter() - start})
    return result, model


def run_efficientnet_activity(activity, pretrained, weight_record, baselines, resnet_results, batch_size, mixed_precision):
    started = time.perf_counter()
    torch.cuda.reset_peak_memory_stats()
    train, val = open_split(activity, "train"), open_split(activity, "val")
    train.preprocess = ArtworkPreprocessor("efficientnet_b0", training=True)
    val.preprocess = ArtworkPreprocessor("efficientnet_b0")
    assert (len(train), len(val)) == COUNTS[activity]
    assert not ({r["student_id"] for r in train.rows} & {r["student_id"] for r in val.rows})
    baseline = baselines["activities"][activity]
    resnet = resnet_results["activities"][activity]
    baseline_hashes = {key.replace("\\", "/"): value for key, value in baselines["source_sha256"].items()}
    source_hashes = {}
    for ds in (train, val):
        rel = ds.split_csv.relative_to(PROJECT_ROOT).as_posix()
        source_hashes[rel] = baseline_hashes[rel]
        for row in ds.rows:
            source_hashes[row["image_path"]] = baseline_hashes[row["image_path"]]
    assert all(digest(PROJECT_ROOT / path) == sha for path, sha in source_hashes.items())
    targets = np.array([[int(row[f]) for f in train.factors] for row in val.rows], dtype=float)
    assert len(resnet["validation_targets"]) == len(val)
    np.testing.assert_array_equal(targets, resnet["validation_targets"])
    assert resnet["validation_image_ids"] == [row["image_id"] for row in val.rows]
    assert [row["image_id"] for row in baseline["validation_predictions"]] == [row["image_id"] for row in val.rows]
    encoder = EfficientNetRegressor(EFFICIENTNET_RECIPES[0], pretrained).to(DEVICE)
    experiments, candidate_states = [], []
    for recipe in EFFICIENTNET_RECIPES:
        stages = {}
        for stage in recipe["stages"]:
            # Each stage caches its own activation boundary; rotated views are generated only for training.
            stage_train = cache_efficient_features(encoder, train, batch_size, mixed_precision, stage)
            stage_val = cache_efficient_features(encoder, val, batch_size, mixed_precision, stage)
            views = [stage_train]
            if recipe["rotation"]:
                rotated = open_split(activity, "train", recipe["rotation"], SEEDS[0])
                rotated.preprocess = ArtworkPreprocessor("efficientnet_b0", training=True, rotation_degrees=recipe["rotation"])
                for epoch_view in (0, 1):
                    rotated.set_epoch(epoch_view)
                    views.append(cache_efficient_features(encoder, rotated, batch_size, mixed_precision, stage))
            result, model = efficient_recipe_run(pretrained, recipe, stage, views, stage_val, train.factors,
                                                 SEEDS[0], batch_size, mixed_precision)
            stages[stage] = result
            candidate_states.append((result["validation"]["overall"]["mae"], stage != "frozen", recipe["head"] != "linear",
                                     recipe, stage, result, cpu_state(model)))
            print(f"  {activity} {recipe['name']} {stage}: epoch {result['best_epoch']}, val MAE {result['validation']['overall']['mae']:.4f}", flush=True)
        experiments.append({"recipe": {k: v for k, v in recipe.items()}, "stages": stages})
    selected = min(candidate_states, key=lambda x: (x[0], x[1], x[2]))
    _, _, _, recipe, stage, primary, model_state = selected
    print(f"  selected {recipe['name']} {stage} for {activity}", flush=True)
    repeats = {}
    for seed in SEEDS[1:]:
        seed_all(seed)
        repeat_encoder = EfficientNetRegressor(EFFICIENTNET_RECIPES[0], pretrained).to(DEVICE)
        train_cache = cache_efficient_features(repeat_encoder, train, batch_size, mixed_precision, stage)
        val_cache = cache_efficient_features(repeat_encoder, val, batch_size, mixed_precision, stage)
        repeat_views = [train_cache]
        if recipe["rotation"]:
            rotated = open_split(activity, "train", recipe["rotation"], seed)
            rotated.preprocess = ArtworkPreprocessor("efficientnet_b0", training=True, rotation_degrees=recipe["rotation"])
            for epoch_view in (0, 1):
                rotated.set_epoch(epoch_view)
                repeat_views.append(cache_efficient_features(repeat_encoder, rotated, batch_size, mixed_precision, stage))
        result, _ = efficient_recipe_run(pretrained, recipe, stage, repeat_views, val_cache, train.factors, seed, batch_size, mixed_precision)
        repeats[str(seed)] = result
        print(f"  {activity} stability seed {seed}: val MAE {result['validation']['overall']['mae']:.4f}", flush=True)
    model = EfficientNetRegressor(recipe).to(DEVICE)
    model.load_state_dict(model_state, strict=True)
    path = AI_ROOT / "models" / f"{activity}_efficientnet_b0.pt"
    checkpoint = {"architecture": "efficientnet_b0", "recipe": recipe, "activity": activity,
                  "factor_order": list(train.factors), "score_range": [1, 4], "output_transform": "unbounded linear; clamp to [1,4] for reported predictions",
                  "pretrained": weight_record, "preprocessing": EFFICIENTNET_PREPROCESSING, "stage": stage,
                  "seed": SEEDS[0], "best_epoch": primary["best_epoch"], "validation_metrics": primary["validation"],
                  "model_state": model_state}
    torch.save(checkpoint, path)
    restored = EfficientNetRegressor(recipe)
    loaded = torch.load(path, map_location="cpu", weights_only=True)
    restored.load_state_dict(loaded["model_state"], strict=True)
    restored.to(DEVICE).eval()
    with torch.no_grad():
        full = []
        for batch in DataLoader(val, batch_size=batch_size, num_workers=0):
            with amp(mixed_precision):
                full.append(restored(batch["image"].to(DEVICE)).float().clamp(1, 4).cpu())
    full = torch.cat(full).numpy().astype(float)
    primary_predictions = np.asarray(primary["validation_predictions"], dtype=float)
    np.testing.assert_allclose(full, primary_predictions, atol=0.002, rtol=0)
    per_seed = {"42": primary["validation"]["overall"]}
    per_seed.update({seed: run["validation"]["overall"] for seed, run in repeats.items()})
    stability = {metric: {"mean": float(np.mean([x[metric] for x in per_seed.values()])),
                          "sample_std": float(np.std([x[metric] for x in per_seed.values()], ddof=1))}
                 for metric in ("mae", "rmse")}
    # Harmonize descriptive validation metrics for prior models using stored predictions only.
    base_rows = baseline["validation_predictions"]
    mean_pred = np.array([r["mean_prediction"] for r in base_rows], dtype=float)
    forest_pred = np.array([r["forest_prediction"] for r in base_rows], dtype=float)
    resnet_pred = np.array(resnet["primary"]["validation_predictions"], dtype=float)
    prior = {}
    for name, pred in (("mean_predictor", mean_pred), ("random_forest", forest_pred), ("resnet18", resnet_pred), ("efficientnet_b0", full)):
        prior[name] = {"standard_metrics": metrics(targets, pred, train.factors), "descriptive_metrics": eff_extra_metrics(targets, pred)}
    assert all(digest(PROJECT_ROOT / p) == sha for p, sha in source_hashes.items())
    return {"training_samples": len(train), "validation_samples": len(val), "factor_order": list(train.factors),
            "source_sha256": source_hashes, "experiments_seed_42": experiments, "selected_recipe": recipe,
            "selected_stage": stage, "primary": primary, "stability_runs": repeats, "per_seed_overall": per_seed,
            "stability": stability, "validation_targets": targets.tolist(),
            "validation_image_ids": [row["image_id"] for row in val.rows],
            "metrics_comparison": prior, "training_vs_validation_mae_gap": {
                factor: primary["validation"]["per_factor"][factor]["mae"] - primary["training"]["per_factor"][factor]["mae"] for factor in train.factors},
            "reloaded_full_image_metrics": metrics(targets, full, train.factors),
            "max_reload_prediction_delta": float(np.max(np.abs(full - primary_predictions))),
            "model_path": path.relative_to(PROJECT_ROOT).as_posix(), "peak_allocated_mib": torch.cuda.max_memory_allocated() / 2**20,
            "peak_reserved_mib": torch.cuda.max_memory_reserved() / 2**20, "duration_seconds": time.perf_counter() - started}


def efficientnet_smoke_test(pretrained, batch_size, mixed_precision):
    ds = open_split("creative_coloring", "train")
    ds.preprocess = ArtworkPreprocessor("efficientnet_b0")
    batch = next(iter(DataLoader(ds, batch_size=min(batch_size, 2), num_workers=0)))
    x, y = batch["image"].to(DEVICE), batch["target"].to(DEVICE, dtype=torch.float32)
    assert x.shape[1:] == (3, 224, 224) and y.shape[1:] == (4,)
    assert ds.factors == ACTIVITY_FACTORS["creative_coloring"]
    model_recipe = EFFICIENTNET_RECIPES[1]
    model = EfficientNetRegressor(model_recipe, pretrained, y.mean(0).cpu()).to(DEVICE)
    assert torch.equal(model.backbone.features[0][0].weight.cpu(), pretrained["features.0.0.weight"])
    for stage in EFFICIENTNET_STAGE_CUTOFFS:
        model.configure_stage(stage)
        before = cpu_state(model.backbone.features[0])
        bns = {n: cpu_state(m) for n, m in model.backbone.named_modules() if isinstance(m, nn.BatchNorm2d)}
        with amp(mixed_precision):
            output = model.predict_encoded(model.encode(x, stage), stage)
            loss = F.smooth_l1_loss(output, y)
        loss.backward()
        assert output.shape == y.shape and torch.isfinite(loss)
        assert any(p.grad is not None and torch.count_nonzero(p.grad) for p in model.head.parameters())
        cutoff = EFFICIENTNET_STAGE_CUTOFFS[stage]
        assert all(p.requires_grad == (stage != "frozen" and int(name.split(".")[1]) >= cutoff)
                   for name, p in model.backbone.named_parameters() if name.startswith("features."))
        assert all(p.grad is None for name, p in model.backbone.named_parameters() if name.startswith("features.") and int(name.split(".")[1]) < cutoff)
        assert torch.equal(before["0.weight"], model.backbone.features[0][0].weight.detach().cpu())
        for name, module in model.backbone.named_modules():
            if isinstance(module, nn.BatchNorm2d):
                assert not module.training
                assert torch.equal(bns[name]["running_mean"], module.running_mean.cpu())
        stream = io.BytesIO()
        torch.save({"architecture": "efficientnet_b0", "state": cpu_state(model)}, stream)
        stream.seek(0)
        restored = EfficientNetRegressor(model_recipe)
        restored.load_state_dict(torch.load(stream, map_location="cpu", weights_only=True)["state"], strict=True)
        restored.to(DEVICE).eval()
        with torch.no_grad(), amp(mixed_precision):
            torch.testing.assert_close(restored(x), model.eval()(x), atol=0.002, rtol=0)
        model.zero_grad(set_to_none=True)
    print("EfficientNet-B0 CUDA/AMP, gradients, frozen BatchNorm and checkpoint smoke tests passed", flush=True)


def efficientnet_main(args):
    if not torch.cuda.is_available():
        raise RuntimeError("CUDA is required for EfficientNet-B0 training")
    for activity in ACTIVITY_FACTORS:
        expected = AI_ROOT / "models" / f"{activity}_efficientnet_b0.pt"
        if expected.exists():
            if not args.replace_incomplete:
                raise FileExistsError(f"Refusing to overwrite existing model artifact: {expected}")
            existing = torch.load(expected, map_location="cpu", weights_only=True)
            if existing.get("architecture") != "efficientnet_b0" or existing.get("activity") != activity:
                raise RuntimeError(f"--replace-incomplete only replaces a matching partial EfficientNet run: {expected}")
    destination = AI_ROOT / "results" / "efficientnet_b0_validation_results.json"
    if destination.exists():
        raise FileExistsError(f"Refusing to overwrite existing report: {destination}")
    torch.set_num_threads(2)
    torch.backends.cudnn.benchmark = False
    torch.backends.cudnn.deterministic = True
    torch.use_deterministic_algorithms(True)
    seed_all(SEEDS[0])
    pretrained, weight_record = get_efficientnet_pretrained()
    efficientnet_smoke_test(pretrained, args.batch_size, not args.fp32)
    if args.smoke_only:
        return
    started = time.perf_counter()
    baseline_path = AI_ROOT / "results" / "baseline_validation_results.json"
    resnet_path = AI_ROOT / "results" / "resnet18_validation_results.json"
    baseline_sha, resnet_sha = digest(baseline_path), digest(resnet_path)
    baselines = json.loads(baseline_path.read_text(encoding="utf-8"))
    resnet_results = json.loads(resnet_path.read_text(encoding="utf-8"))
    protected_paths = [baseline_path, resnet_path]
    protected_paths += [AI_ROOT / "models" / f"{a}_{suffix}" for a in ACTIVITY_FACTORS
                        for suffix in ("baselines.joblib", "resnet18.pt")]
    protected_hashes = {str(p): digest(p) for p in protected_paths}
    report = {
        "architecture": "efficientnet_b0", "pretrained": weight_record,
        "python": os.sys.version.split()[0], "torch": str(torch.__version__),
        "torchvision": str(torchvision.__version__), "numpy": np.__version__, "pillow": PIL.__version__,
        "gpu": torch.cuda.get_device_name(), "cuda_runtime": torch.version.cuda,
        "cudnn": torch.backends.cudnn.version(), "amp": not args.fp32, "batch_size": args.batch_size,
        "deterministic_algorithms": True, "seeds": list(SEEDS), "primary_seed": SEEDS[0],
        "test_accessed": False, "baseline_sha256": baseline_sha, "resnet18_results_sha256": resnet_sha,
        "experiment_protocol": {
            "recipes_seed_42": [{k: v for k, v in r.items()} for r in EFFICIENTNET_RECIPES],
            "comparable_recipes": [r["name"] for r in EFFICIENTNET_RECIPES[:3]],
            "targeted_recipes": [r["name"] for r in EFFICIENTNET_RECIPES[3:]],
            "stages": {"frozen": "all EfficientNet feature stages frozen; head trained",
                       "last_stage": "features[7:] selectively fine-tuned plus head",
                       "two_late_stages": "features[6:] selectively fine-tuned plus head"},
            "selection": "minimum overall validation MAE; ties prefer fewer trainable backbone stages then linear head",
            "stability": "selected recipe and phase repeated once with seeds 123 and 2026; seed 42 remains primary",
        },
        "training": {"optimizer": "AdamW", "loss": "Smooth L1; recipe beta recorded per configuration",
                     "max_gradient_norm": 1.0, "epoch_limits": EPOCH_LIMITS, "early_stopping_patience": PATIENCE,
                     "scheduler": "ReduceLROnPlateau on validation MAE, patience 3, factor 0.5",
                     "batch_norm": "all running statistics kept frozen in eval mode",
                     "augmentation": "optional seeded training-only rotations up to +/-5 degrees; original plus two rotated views cycled",
                     "score_range": "unbounded linear training outputs; clamped to [1,4] for reported inference scores"},
        "preprocessing": EFFICIENTNET_PREPROCESSING, "activities": {},
    }
    for activity in ACTIVITY_FACTORS:
        torch.cuda.empty_cache()
        print(f"EfficientNet-B0 {activity}", flush=True)
        report["activities"][activity] = run_efficientnet_activity(
            activity, pretrained, weight_record, baselines, resnet_results, args.batch_size, not args.fp32)
    if digest(baseline_path) != baseline_sha or digest(resnet_path) != resnet_sha:
        raise RuntimeError("Baseline or ResNet18 results changed during EfficientNet experiment")
    changed = [p for p, sha in protected_hashes.items() if digest(Path(p)) != sha]
    if changed:
        raise RuntimeError(f"Prior experiment artifacts changed: {changed}")
    report["previous_artifacts_unchanged"] = True
    report["duration_seconds"] = time.perf_counter() - started
    report["limitations"] = [
        "Validation data was used for configuration selection; validation metrics are not an independent final estimate.",
        "Small validation sets and sparse rubric levels limit metric precision; R2 can be negative.",
        "Transfer learning from ImageNet may not align with young children's artwork; no test split was accessed.",
    ]
    destination.write_text(json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(f"Completed EfficientNet-B0 in {report['duration_seconds']:.1f}s; results: {destination.name}", flush=True)


class MobileNetRegressor(EfficientNetRegressor):
    """Reuse feature caching and regression stages with MobileNet's 960 features."""
    stage_cutoffs = {"frozen": 17, "last_stage": 13}

    def __init__(self, recipe, pretrained=None, means=None):
        nn.Module.__init__(self)
        self.backbone = mobilenet_v3_large(weights=None)
        if pretrained is not None:
            self.backbone.load_state_dict(pretrained, strict=True)
        self.backbone.classifier = nn.Identity()
        output = nn.Linear(128 if recipe["head"] == "mlp" else 960, 4)
        self.head = output if recipe["head"] == "linear" else nn.Sequential(
            nn.Linear(960, 128), nn.ReLU(), nn.Dropout(recipe["dropout"]), output)
        if means is not None:
            nn.init.normal_(output.weight, std=0.001)
            with torch.no_grad():
                output.bias.copy_(means.float())


class CumulativeOrdinalHead(nn.Module):
    """Cumulative logits with ordered, factor-specific thresholds."""
    def __init__(self, input_size, means):
        super().__init__()
        self.location = nn.Linear(input_size, 4)
        self.base_threshold = nn.Parameter(torch.full((4,), 0.0))
        self.threshold_steps = nn.Parameter(torch.zeros(4, 2))
        nn.init.normal_(self.location.weight, std=0.001)
        with torch.no_grad():
            self.location.bias.copy_(means.float() - 2.5)

    def thresholds(self):
        first = self.base_threshold[:, None]
        increments = F.softplus(self.threshold_steps) + 1e-4
        return torch.cat([first, first + increments[:, :1], first + increments.sum(1, keepdim=True)], dim=1)

    def forward(self, features):
        latent = self.location(features.float())
        return latent.unsqueeze(-1) - self.thresholds().unsqueeze(0)

    def expected_score(self, logits):
        return 1.0 + torch.sigmoid(logits.float()).sum(dim=-1)


def ordinal_cache(arch, model, ds, stage, batch_size, mixed, mobile_recipe=None):
    model.eval(); features=[]; targets=[]
    for b in DataLoader(ds,batch_size=batch_size,num_workers=0,pin_memory=True):
        with torch.inference_mode(), amp(mixed):
            x=b['image'].to(DEVICE,dtype=torch.float32,non_blocking=True)
            if arch=='resnet18':
                v=model.pool(model.stem(x)) if stage=='frozen' else model.stem(x)
            else: v=model.encode(x,stage)
            cpu=v.detach().cpu()
        features.append(cpu.clone())
        targets.append(b['target'].float().cpu())
        del x,v,cpu
    return torch.cat(features),torch.cat(targets)


def ordinal_logits(model,arch,features,stage):
    if arch=='resnet18' and stage!='frozen': features=model.pool(features)
    elif arch!='resnet18' and stage!='frozen':
        cut=model.stage_cutoffs[stage]
        features=model.backbone.features[cut:](features)
        features=model.backbone.avgpool(features).flatten(1)
    return model.head(features.float())


def ordinal_metric(target,pred,factors):
    out=metrics(target,pred,factors); rounded=np.clip(np.rint(pred),1,4)
    out['descriptive']=eff_extra_metrics(target,pred)
    for i,f in enumerate(factors):
        q=rounded[:,i]; y=target[:,i]; e=np.abs(pred[:,i]-y)
        out['per_factor'][f].update({'macro_f1':float(f1_score(y,q,labels=[1,2,3,4],average='macro',zero_division=0)),
          'quadratic_weighted_kappa':float(cohen_kappa_score(y,q,labels=[1,2,3,4],weights='quadratic')),
          'within_1_point':float((e<=1).mean())})
    return out


def train_ordinal_stage(model,arch,stage,train_views,val_cache,factors,batch_size,mixed,recipe,seed=42):
    model.backbone.eval().requires_grad_(False)
    if arch=='resnet18' and stage=='last_stage': model.backbone.layer4.requires_grad_(True)
    elif arch!='resnet18' and stage!='frozen':
        for layer in list(model.backbone.features.children())[model.stage_cutoffs[stage]:]: layer.requires_grad_(True)
    model.backbone.eval()
    params=[{'params':list(model.head.parameters()),'lr':recipe['head_lr']}]
    if stage!='frozen':
        bp=[p for p in model.backbone.parameters() if p.requires_grad]
        params.append({'params':bp,'lr':recipe['backbone_lr']})
    opt=torch.optim.AdamW(params,weight_decay=.0001); sched=torch.optim.lr_scheduler.ReduceLROnPlateau(opt,factor=.5,patience=3)
    scaler=torch.amp.GradScaler('cuda',enabled=mixed,init_scale=1024); trainable=[p for p in model.parameters() if p.requires_grad]
    best=None; stale=0; history=[]; generator=torch.Generator().manual_seed(seed)
    for epoch in range(1,(30 if stage=='frozen' else 40)+1):
        model.backbone.eval(); model.head.train(); ft,yt=train_views[(epoch-1)%len(train_views)]
        for ix in torch.randperm(len(yt),generator=generator).split(batch_size):
            opt.zero_grad(set_to_none=True)
            inputs=ft[ix].to(DEVICE); labels=yt[ix].to(DEVICE)
            with amp(mixed): logits=ordinal_logits(model,arch,inputs,stage); target=torch.stack([(labels>k).float() for k in (1,2,3)],-1); loss=F.binary_cross_entropy_with_logits(logits,target)
            scaler.scale(loss).backward(); scaler.unscale_(opt); nn.utils.clip_grad_norm_(trainable,1,error_if_nonfinite=True); scaler.step(opt); scaler.update()
        model.head.eval()
        with torch.no_grad(),amp(mixed):
            vp=torch.cat([ordinal_logits(model,arch,x.to(DEVICE),stage).float().cpu() for x in val_cache[0].split(batch_size)])
            pred=(1+torch.sigmoid(vp).sum(-1)).clamp(1,4); mae=(pred-val_cache[1]).abs().mean().item()
        sched.step(mae); history.append({'epoch':epoch,'validation_mae':mae})
        if best is None or mae<best['mae']:
            best={'mae':mae,'epoch':epoch,'state':cpu_state(model)}; stale=0
        else: stale+=1
        if stale>=7: break
    model.load_state_dict(best['state']); best['history']=history
    return best


def mobile_metrics(targets, predictions, factors):
    result = metrics(targets, predictions, factors)
    result["descriptive"] = eff_extra_metrics(targets, predictions)
    for i, factor in enumerate(factors):
        extra = eff_extra_metrics(targets[:, i:i+1], predictions[:, i:i+1])
        result["per_factor"][factor].update({k: v for k, v in extra.items() if k != "prediction_distribution"})
    return result


def save_mobile_report(path, report):
    # Serialize completely before opening the sole report; tensors never enter it.
    payload = json.dumps(report, indent=2, allow_nan=False)
    json.loads(payload)
    with path.open("w", encoding="utf-8") as output:
        output.write(payload + "\n")
        output.flush()
        os.fsync(output.fileno())


def mobilenet_main(args):
    if not torch.cuda.is_available():
        raise RuntimeError("CUDA is required")
    torch.set_num_threads(2)
    torch.backends.cudnn.benchmark = False
    torch.backends.cudnn.deterministic = True
    torch.use_deterministic_algorithms(True)
    seed_all(42)
    weights = MobileNet_V3_Large_Weights.IMAGENET1K_V2
    pretrained = weights.get_state_dict(progress=True, check_hash=True)
    filename = weights.url.rsplit("/", 1)[1]
    sha = digest(Path(torch.hub.get_dir()) / "checkpoints" / filename)
    assert sha.startswith(filename.rsplit("-", 1)[1].split(".")[0])
    weight_record = {"enum": str(weights), "url": weights.url, "sha256": sha}
    recipes = [dict(r, stages=("frozen", "last_stage")) for r in EFFICIENTNET_RECIPES[:3]]
    path = AI_ROOT / "results" / "mobilenet_v3_large_validation_results.json"
    prior_paths = [AI_ROOT / "results" / f"{n}_validation_results.json" for n in ("baseline", "resnet18", "efficientnet_b0")]
    previous = [json.loads(p.read_text(encoding="utf-8")) for p in prior_paths]
    baselines, resnet, efficient = previous
    prior_paths += [AI_ROOT / "models" / f"{a}_{suffix}" for a in ACTIVITY_FACTORS
                    for suffix in ("baselines.joblib", "resnet18.pt", "efficientnet_b0.pt")]
    protected = {p.relative_to(PROJECT_ROOT).as_posix(): digest(p) for p in prior_paths}
    mixed = not args.fp32
    if path.exists():
        report = json.loads(path.read_text(encoding="utf-8"))
        assert report["prior_sha256"] == protected
        assert report["batch_size"] == args.batch_size and report["amp"] == mixed
        assert report["recipes"] == json.loads(json.dumps(recipes))
    else:
        report = {"architecture": "mobilenet_v3_large", "pretrained": weight_record,
                  "seed": 42, "batch_size": args.batch_size, "amp": mixed, "recipes": recipes,
                  "python": os.sys.version.split()[0], "torch": str(torch.__version__), "torchvision": str(torchvision.__version__),
                  "gpu": torch.cuda.get_device_name(), "cuda": torch.version.cuda,
                  "prior_sha256": protected, "test_accessed": False, "activities": {},
                  "training": {"optimizer": "AdamW", "loss": "Smooth L1 beta=1", "weight_decay": 0.0001,
                               "epoch_limits": EPOCH_LIMITS, "patience": PATIENCE, "gradient_clip": 1.0,
                               "fine_tuning": "features[13:] plus head, warm-started from best frozen checkpoint; BatchNorm eval",
                               "scheduler": "ReduceLROnPlateau patience=3 factor=0.5",
                               "augmentation": "original plus two seeded rotated training views cycled across epochs",
                               "output": "linear training outputs; inference clipped to [1,4]",
                               "selection": "minimum overall validation MAE across both phases; seed 42 only"},
                  "preprocessing": dict(EFFICIENTNET_PREPROCESSING, backbone="mobilenet_v3_large"),
                  "duration_seconds": 0.0, "status": "in_progress"}
    # Preflight uses a representative real result, confirms actual JSON round-trip before training.
    dummy = mobile_metrics(np.ones((2, 4)), np.full((2, 4), 2.0), ACTIVITY_FACTORS["creative_coloring"])
    json.loads(json.dumps({"report": report, "metrics": dummy}, allow_nan=False))
    model = MobileNetRegressor(recipes[1], pretrained).to(DEVICE)
    assert torch.equal(model.backbone.features[0][0].weight.cpu(), pretrained["features.0.0.weight"])
    x = torch.zeros(2, 3, 224, 224, device=DEVICE)
    for stage in ("frozen", "last_stage"):
        model.configure_stage(stage)
        scaler = torch.amp.GradScaler("cuda", enabled=mixed, init_scale=1024)
        with amp(mixed):
            out = model(x)
            loss = F.smooth_l1_loss(out, torch.full_like(out, 3))
        scaler.scale(loss).backward()
        assert out.shape == (2, 4) and torch.isfinite(loss)
        assert all(not m.training for m in model.backbone.modules() if isinstance(m, nn.BatchNorm2d))
        assert any(p.grad is not None for p in model.head.parameters())
        assert all(p.grad is None for p in model.backbone.features[:13].parameters())
        assert any(p.grad is not None for p in model.backbone.features[13:].parameters()) == (stage == "last_stage")
        model.zero_grad(set_to_none=True)
    del model
    print("MobileNet pretrained/CUDA/AMP/gradient/BatchNorm and JSON serialization preflight passed", flush=True)
    if args.smoke_only:
        return
    save_mobile_report(path, report)
    for activity, factors in ACTIVITY_FACTORS.items():
        started = time.perf_counter()
        torch.cuda.reset_peak_memory_stats()
        train, val = open_split(activity, "train"), open_split(activity, "val")
        train.preprocess = ArtworkPreprocessor("mobilenet_v3_large", training=True)
        val.preprocess = ArtworkPreprocessor("mobilenet_v3_large")
        assert (len(train), len(val)) == COUNTS[activity]
        assert not ({r["student_id"] for r in train.rows} & {r["student_id"] for r in val.rows})
        expected_hashes = {k.replace("\\", "/"): v for k, v in baselines["source_sha256"].items()}
        sources = {ds.split_csv.relative_to(PROJECT_ROOT).as_posix(): digest(ds.split_csv) for ds in (train, val)}
        sources.update({r["image_path"]: digest(PROJECT_ROOT / r["image_path"]) for ds in (train, val) for r in ds.rows})
        assert all(expected_hashes[k] == v for k, v in sources.items())
        targets = np.array([[int(r[f]) for f in factors] for r in val.rows], dtype=float)
        assert [r["image_id"] for r in val.rows] == resnet["activities"][activity]["validation_image_ids"]
        item = report["activities"].setdefault(activity, {"training_samples": len(train), "validation_samples": len(val),
            "factor_order": list(factors), "source_sha256": sources, "experiments": [], "selected": None})
        assert item["source_sha256"] == sources
        checkpoint_path = AI_ROOT / "models" / f"{activity}_mobilenet_v3_large.pt"
        if not item["selected"] and checkpoint_path.exists():
            raise FileExistsError(f"Checkpoint exists without a resumable report selection: {checkpoint_path}")
        encoder = MobileNetRegressor(recipes[0], pretrained).to(DEVICE).eval()
        caches = {s: (cache_efficient_features(encoder, train, args.batch_size, mixed, s),
                      cache_efficient_features(encoder, val, args.batch_size, mixed, s)) for s in ("frozen", "last_stage")}
        for recipe in recipes:
            if any(e["recipe"]["name"] == recipe["name"] for e in item["experiments"]):
                continue
            seed_all(42)
            model = MobileNetRegressor(recipe, pretrained, caches["frozen"][0][1].mean(0).cpu()).to(DEVICE)
            experiment = {"recipe": recipe, "stages": {}}
            for stage in ("frozen", "last_stage"):
                views = [caches[stage][0]]
                if recipe["rotation"]:
                    rotated = open_split(activity, "train", recipe["rotation"], 42)
                    rotated.preprocess = ArtworkPreprocessor("mobilenet_v3_large", training=True, rotation_degrees=5)
                    for epoch in (0, 1):
                        rotated.set_epoch(epoch)
                        views.append(cache_efficient_features(encoder, rotated, args.batch_size, mixed, stage))
                stage_start = time.perf_counter()
                result = fit_efficient_stage(model, recipe, stage, views, caches[stage][1], args.batch_size, 42, mixed)
                result.pop("model_state")
                pred = efficient_predict_cached(model, caches[stage][1], stage, args.batch_size, mixed).cpu().numpy().astype(float)
                train_pred = efficient_predict_cached(model, views[0], stage, args.batch_size, mixed).cpu().numpy().astype(float)
                result.update({"validation": mobile_metrics(targets, pred, factors),
                               "training": mobile_metrics(views[0][1].cpu().numpy(), train_pred, factors),
                               "validation_predictions": pred.tolist(), "duration_seconds": time.perf_counter() - stage_start})
                experiment["stages"][stage] = result
                if item["selected"] is None or result["validation"]["overall"]["mae"] < item["selected"]["validation"]["overall"]["mae"]:
                    item["selected"] = {"recipe": recipe, "stage": stage, "best_epoch": result["best_epoch"],
                                        "validation": result["validation"], "validation_predictions": pred.tolist()}
                    torch.save({"architecture": "mobilenet_v3_large", "recipe": recipe, "activity": activity,
                                "factor_order": list(factors), "seed": 42, "score_range": [1, 4],
                                "pretrained": weight_record, "preprocessing": report["preprocessing"],
                                "stage": stage, "best_epoch": result["best_epoch"], "model_state": cpu_state(model)}, checkpoint_path)
                print(f"{activity} {recipe['name']} {stage}: MAE {result['validation']['overall']['mae']:.4f}, epoch {result['best_epoch']}", flush=True)
            item["experiments"].append(experiment)
            save_mobile_report(path, report)
        saved = torch.load(checkpoint_path, map_location="cpu", weights_only=True)
        restored = MobileNetRegressor(saved["recipe"]).to(DEVICE)
        restored.load_state_dict(saved["model_state"], strict=True)
        restored.eval()
        full = []
        with torch.no_grad():
            for batch in DataLoader(val, batch_size=args.batch_size, num_workers=0):
                with amp(mixed):
                    full.append(restored(batch["image"].to(DEVICE)).float().clamp(1, 4).cpu().numpy())
        full = np.concatenate(full).astype(float)
        np.testing.assert_allclose(full, item["selected"]["validation_predictions"], atol=0.002, rtol=0)
        assert np.isfinite(full).all() and ((full >= 1) & (full <= 4)).all()
        reloaded = mobile_metrics(targets, full, factors)
        np.testing.assert_allclose([reloaded["overall"][k] for k in ("mae", "rmse", "r2")],
                                   [item["selected"]["validation"]["overall"][k] for k in ("mae", "rmse", "r2")], atol=0.002)
        rows = baselines["activities"][activity]["validation_predictions"]
        assert [r["image_id"] for r in rows] == [r["image_id"] for r in val.rows]
        np.testing.assert_array_equal(targets, [r["target"] for r in rows])
        comparisons = {"mean_predictor": np.array([r["mean_prediction"] for r in rows]),
                       "random_forest": np.array([r["forest_prediction"] for r in rows]),
                       "resnet18": np.array(resnet["activities"][activity]["primary"]["validation_predictions"]),
                       "efficientnet_b0": np.array(efficient["activities"][activity]["primary"]["validation_predictions"]),
                       "mobilenet_v3_large": full}
        item["comparison"] = {k: mobile_metrics(targets, p, factors) for k, p in comparisons.items()}
        item.update({"validation_targets": targets.tolist(), "checkpoint_reload_verified": True,
                     "max_reload_delta": float(np.max(np.abs(full - item["selected"]["validation_predictions"]))),
                     "peak_allocated_mib": torch.cuda.max_memory_allocated() / 2**20,
                     "peak_reserved_mib": torch.cuda.max_memory_reserved() / 2**20,
                     "model_path": checkpoint_path.relative_to(PROJECT_ROOT).as_posix()})
        assert all(digest(PROJECT_ROOT / k) == v for k, v in sources.items())
        report["duration_seconds"] += time.perf_counter() - started
        save_mobile_report(path, report)
    assert all(digest(PROJECT_ROOT / k) == v for k, v in protected.items())
    report.update({"status": "completed", "prior_artifacts_unchanged": True, "source_integrity_verified": True})
    save_mobile_report(path, report)
    print(f"MobileNet complete: {report['duration_seconds']:.1f}s", flush=True)


def ordinal_predictions(model, arch, cache, stage, size, mixed):
    model.eval()
    with torch.inference_mode(), amp(mixed):
        logits = torch.cat([ordinal_logits(model, arch, x.to(DEVICE), stage).float().cpu()
                            for x in cache[0].split(size)])
    probabilities = logits.sigmoid()
    assert (probabilities[..., :-1] >= probabilities[..., 1:]).all()
    return (1 + probabilities.sum(-1)).numpy().astype(float)


def ordinal_model(arch, recipe, means, state=None):
    if arch == 'resnet18': model = ResNetRegressor(recipe, state)
    elif arch == 'efficientnet_b0': model = EfficientNetRegressor(recipe, state)
    else: model = MobileNetRegressor(recipe, state)
    # Preserve the selected 128-unit MLP, activation and dropout.
    model.head[-1] = CumulativeOrdinalHead(128, means)
    return model.to(DEVICE)


def ordinal_main(args):
    if not torch.cuda.is_available(): raise RuntimeError('CUDA required')
    torch.set_num_threads(2); torch.backends.cudnn.deterministic=True
    torch.backends.cudnn.benchmark=False; torch.use_deterministic_algorithms(True)
    mixed=not args.fp32
    dest=AI_ROOT/'results'/'ordinal_validation_results.json'
    prior={n:json.loads((AI_ROOT/'results'/f'{n}_validation_results.json').read_text()) for n in ('baseline','resnet18','efficientnet_b0','mobilenet_v3_large')}
    protected=[AI_ROOT/'results'/f'{n}_validation_results.json' for n in prior]
    protected += [AI_ROOT/'models'/f'{a}_{suffix}' for a in ACTIVITY_FACTORS for suffix in ('baselines.joblib','resnet18.pt','efficientnet_b0.pt','mobilenet_v3_large.pt')]
    hashes={str(p):digest(p) for p in protected}
    specs={'creative_coloring':('mobilenet_v3_large',2,('frozen',)),
           'creative_drawing':('efficientnet_b0',5,('frozen','last_stage','two_late_stages')),
           'picture_completion':('resnet18',1,('frozen','last_stage'))}
    report=json.loads(dest.read_text()) if dest.exists() else {
        'method':'proportional-odds cumulative BCE; ordered softplus threshold increments',
        'seed':42,'batch_size':args.batch_size,'amp':mixed,'test_accessed':False,
        'activities':{},'status':'in_progress','duration_seconds':0,
        'configuration':'one selected recipe per activity; no class weights; early stop patience 7; 30 frozen/40 fine-tune epochs; validation MAE selection',
        'python':os.sys.version.split()[0],'torch':str(torch.__version__),'gpu':torch.cuda.get_device_name()}
    json.loads(json.dumps(report,allow_nan=False))
    # Memory/gradient smoke test before any dataset training.
    seed_all(42)
    recipe=dict(EFFICIENTNET_RECIPES[2]); smoke=ordinal_model('mobilenet_v3_large',recipe,torch.full((4,),2.5))
    for stage in ('frozen','last_stage'):
        smoke.configure_stage(stage)
        with torch.inference_mode(),amp(mixed):
            enc=smoke.encode(torch.zeros(8,3,224,224,device=DEVICE),stage).cpu()
        enc=enc.clone(); assert enc.device.type=='cpu' and not enc.requires_grad
        with amp(mixed):
            logits=ordinal_logits(smoke,'mobilenet_v3_large',enc.to(DEVICE),stage)
            loss=F.binary_cross_entropy_with_logits(logits,torch.zeros_like(logits))
        loss.backward()
        assert all(p.grad is not None for p in smoke.head.parameters())
        assert any(p.grad is not None for p in smoke.backbone.features[13:].parameters()) == (stage!='frozen')
        assert (logits[...,0]>=logits[...,1]).all() and (logits[...,1]>=logits[...,2]).all()
        smoke.zero_grad(set_to_none=True)
    del smoke,enc,logits,loss; torch.cuda.empty_cache()
    print('CPU-cache, batch-8 CUDA/AMP, monotonicity and fine-tune gradient smoke test passed',flush=True)
    if args.smoke_only: return
    for activity,(arch,index,plan) in specs.items():
        item=report['activities'].get(activity)
        if item and item.get('complete'): continue
        started=time.perf_counter(); seed_all(42); torch.cuda.empty_cache(); torch.cuda.reset_peak_memory_stats()
        recipe=dict(RECIPES[index] if arch=='resnet18' else EFFICIENTNET_RECIPES[index])
        if arch=='resnet18': pretrained,weight_record=get_pretrained()
        elif arch=='efficientnet_b0': pretrained,weight_record=get_efficientnet_pretrained()
        else:
            w=MobileNet_V3_Large_Weights.IMAGENET1K_V2
            pretrained=w.get_state_dict(progress=True,check_hash=True)
            weight_record={'enum':str(w),'sha256':digest(Path(torch.hub.get_dir())/'checkpoints'/w.url.rsplit('/',1)[1])}
        train,val=open_split(activity,'train'),open_split(activity,'val')
        train.preprocess=ArtworkPreprocessor(arch,training=True)
        val.preprocess=ArtworkPreprocessor(arch)
        assert (len(train),len(val))==COUNTS[activity]
        assert not ({r['student_id'] for r in train.rows}&{r['student_id'] for r in val.rows})
        expected={k.replace('\\','/'):v for k,v in prior['baseline']['source_sha256'].items()}
        sources={ds.split_csv.relative_to(PROJECT_ROOT).as_posix():digest(ds.split_csv) for ds in (train,val)}
        sources.update({r['image_path']:digest(PROJECT_ROOT/r['image_path']) for ds in (train,val) for r in ds.rows})
        assert all(expected[k]==v for k,v in sources.items())
        y=np.array([[int(r[f]) for f in train.factors] for r in val.rows],float)
        means=torch.tensor([[int(r[f]) for f in train.factors] for r in train.rows],dtype=torch.float32).mean(0)
        model=ordinal_model(arch,recipe,means,pretrained)
        ckpt=AI_ROOT/'models'/f'{activity}_ordinal.pt'
        item=report['activities'].setdefault(activity,{'architecture':arch,'recipe':recipe,'stages':{},'factor_order':list(train.factors),'source_sha256':sources,'training_samples':len(train),'validation_samples':len(val)})
        if item['stages']:
            saved=torch.load(ckpt,map_location='cpu',weights_only=True);model.load_state_dict(saved['model_state'])
        elif ckpt.exists(): raise FileExistsError('Unmatched ordinal checkpoint')
        for stage in plan:
            if stage in item['stages']: continue
            # Cache only the immutable prefix; trainable suffix recomputed per batch.
            caches=[ordinal_cache(arch,model,train,stage,args.batch_size,mixed)]
            if recipe.get('rotation'):
                aug=open_split(activity,'train',5,42);aug.preprocess=ArtworkPreprocessor(arch,training=True,rotation_degrees=5)
                for ep in (0,1):
                    aug.set_epoch(ep);caches.append(ordinal_cache(arch,model,aug,stage,args.batch_size,mixed))
            vc=ordinal_cache(arch,model,val,stage,args.batch_size,mixed)
            result=train_ordinal_stage(model,arch,stage,caches,vc,train.factors,args.batch_size,mixed,recipe)
            result.pop('state'); pred=ordinal_predictions(model,arch,vc,stage,args.batch_size,mixed)
            tp=ordinal_predictions(model,arch,caches[0],stage,args.batch_size,mixed)
            result.update(validation=ordinal_metric(y,pred,train.factors),training=ordinal_metric(caches[0][1].numpy(),tp,train.factors),validation_predictions=pred.tolist())
            item['stages'][stage]=result
            best=min(item['stages'],key=lambda s:item['stages'][s]['validation']['overall']['mae'])
            if best==stage:
                item['selected_stage']=stage
                torch.save({'architecture':arch,'recipe':recipe,'stage':stage,'model_state':cpu_state(model),'factor_order':list(train.factors),'pretrained':weight_record,'seed':42},ckpt)
            save_mobile_report(dest,report)
            print(activity,stage,result['validation']['overall'],flush=True)
            del caches,vc,tp,pred;torch.cuda.empty_cache()
        saved=torch.load(ckpt,map_location='cpu',weights_only=True);model.load_state_dict(saved['model_state'])
        # Verify inference from full original validation images, independently of cache.
        model.eval();full=[]
        with torch.inference_mode(),amp(mixed):
            for batch in DataLoader(val,batch_size=args.batch_size,num_workers=0):
                x=batch['image'].to(DEVICE)
                ft=model.pool(model.stem(x)) if arch=='resnet18' else model.encode(x,'frozen')
                full.append((1+model.head(ft.float()).float().sigmoid().sum(-1)).cpu().numpy())
        full=np.concatenate(full).astype(float)
        selected=item['stages'][item['selected_stage']]
        np.testing.assert_allclose(full,selected['validation_predictions'],atol=.003,rtol=0)
        item.update(checkpoint_verified=True,reloaded_metrics=ordinal_metric(y,full,train.factors),validation_targets=y.tolist(),peak_allocated_mib=torch.cuda.max_memory_allocated()/2**20,peak_reserved_mib=torch.cuda.max_memory_reserved()/2**20,complete=True,duration_seconds=time.perf_counter()-started)
        assert all(digest(PROJECT_ROOT/k)==v for k,v in sources.items())
        report['duration_seconds']+=item['duration_seconds'];save_mobile_report(dest,report)
        del model,pretrained,saved,full;torch.cuda.empty_cache()
    assert all(digest(Path(p))==sha for p,sha in hashes.items())
    report.update(status='completed',prior_artifacts_unchanged=True)
    save_mobile_report(dest,report)
    print('Ordinal completed',report['duration_seconds'],flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--batch-size", type=int, choices=(2, 4, 8), default=8)
    parser.add_argument("--fp32", action="store_true", help="Disable mixed precision if AMP is unstable")
    parser.add_argument("--smoke-only", action="store_true")
    parser.add_argument("--architecture", choices=("resnet18", "efficientnet_b0", "mobilenet_v3_large"), default="resnet18")
    parser.add_argument("--ordinal", action="store_true")
    parser.add_argument("--replace-incomplete", action="store_true", help="Replace matching EfficientNet checkpoints from a run whose consolidated report was not written")
    args = parser.parse_args()
    if args.ordinal: ordinal_main(args); return
    if args.architecture == "mobilenet_v3_large":
        mobilenet_main(args)
        return
    if args.architecture == "efficientnet_b0":
        efficientnet_main(args)
        return
    if not torch.cuda.is_available():
        raise RuntimeError("CUDA is required for this run")
    torch.set_num_threads(2)
    torch.backends.cudnn.benchmark = False
    torch.backends.cudnn.deterministic = True
    torch.use_deterministic_algorithms(True)
    seed_all(SEEDS[0])
    pretrained, weight_record = get_pretrained()
    smoke_test(pretrained, args.batch_size, not args.fp32)
    if args.smoke_only:
        return

    started = time.perf_counter()
    baseline_path = AI_ROOT / "results" / "baseline_validation_results.json"
    baseline_hash = digest(baseline_path)
    baselines = json.loads(baseline_path.read_text(encoding="utf-8"))
    report = {
        "architecture": "resnet18", "pretrained": weight_record,
        "python": os.sys.version.split()[0], "torch": str(torch.__version__),
        "torchvision": str(torchvision.__version__), "numpy": np.__version__,
        "pillow": PIL.__version__,
        "gpu": torch.cuda.get_device_name(), "cuda_runtime": torch.version.cuda,
        "cudnn": torch.backends.cudnn.version(), "amp": not args.fp32, "batch_size": args.batch_size,
        "deterministic_algorithms": True, "seeds": list(SEEDS), "primary_seed": SEEDS[0],
        "training": {
            "optimizer": "AdamW", "loss": "Smooth L1 (beta=1)", "max_gradient_norm": 1.0,
            "weight_decay": 0.0001, "epoch_limits": EPOCH_LIMITS, "early_stopping_patience": PATIENCE,
            "scheduler": "ReduceLROnPlateau on validation MAE, patience 3, factor 0.5",
            "rotated_views": "Rotation recipe cycles the original and two seeded rotated views",
            "fine_tuning": "layer4 and head; all backbone BatchNorm running statistics frozen",
            "selection": "minimum overall validation MAE, ties prefer frozen then linear",
        },
        "preprocessing": PREPROCESSING, "test_accessed": False, "baseline_sha256": baseline_hash,
        "activities": {},
    }
    for activity in ACTIVITY_FACTORS:
        torch.cuda.empty_cache()
        print(activity, flush=True)
        report["activities"][activity] = run_activity(
            activity, pretrained, weight_record, baselines,
            args.batch_size, not args.fp32,
        )
    assert digest(baseline_path) == baseline_hash
    report["duration_seconds"] = time.perf_counter() - started
    path = AI_ROOT / "results" / "resnet18_validation_results.json"
    path.write_text(json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(f"Completed in {report['duration_seconds']:.1f} s. Results: {path.name}", flush=True)


if __name__ == "__main__":
    main()
