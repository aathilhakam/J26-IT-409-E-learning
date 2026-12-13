"""Image preprocessing and student-level dataset loading for SmartPlay C3."""

from __future__ import annotations

import csv
import random
from pathlib import Path
from typing import Any

import numpy as np
import torch
from PIL import Image, ImageOps
from torch.utils.data import DataLoader, Dataset
from torchvision.models import (
    EfficientNet_B0_Weights,
    MobileNet_V3_Large_Weights,
    MobileNet_V3_Small_Weights,
    ResNet18_Weights,
)
from torchvision.transforms import functional as TF


PROJECT_ROOT = Path(__file__).resolve().parents[2]
IMAGE_SIZE = 224

ACTIVITY_FACTORS: dict[str, tuple[str, ...]] = {
    "creative_coloring": (
        "originality",
        "elaboration",
        "colour_exploration",
        "visual_organisation",
    ),
    "creative_drawing": (
        "originality",
        "elaboration",
        "colour_exploration",
        "visual_organisation",
    ),
    "picture_completion": (
        "originality",
        "elaboration",
        "transformation",
        "organisation",
    ),
}

BACKBONE_WEIGHTS = {
    "resnet18": ResNet18_Weights.DEFAULT,
    "efficientnet_b0": EfficientNet_B0_Weights.DEFAULT,
    "mobilenet_v3": MobileNet_V3_Large_Weights.DEFAULT,
    "mobilenet_v3_large": MobileNet_V3_Large_Weights.DEFAULT,
    "mobilenet_v3_small": MobileNet_V3_Small_Weights.DEFAULT,
}
SUPPORTED_BACKBONES = set(BACKBONE_WEIGHTS)


class ArtworkPreprocessor:
    """Orient, contain, tensorize and normalize artwork without cropping it."""

    def __init__(
        self,
        backbone: str = "resnet18",
        *,
        training: bool = False,
        rotation_degrees: float = 0.0,
    ) -> None:
        if backbone not in SUPPORTED_BACKBONES:
            raise ValueError(f"Unsupported backbone: {backbone}")
        if not 0.0 <= rotation_degrees <= 5.0:
            raise ValueError("rotation_degrees must be between 0 and 5")
        if rotation_degrees and not training:
            raise ValueError("Rotation augmentation is allowed for training data only")
        self.backbone = backbone
        self.training = training
        self.rotation_degrees = rotation_degrees
        image_net_transform = BACKBONE_WEIGHTS[backbone].transforms()
        self.mean = tuple(image_net_transform.mean)
        self.std = tuple(image_net_transform.std)

    def rotation_angle(self, seed: int) -> float:
        """Return a reproducible training angle within the configured bounds."""
        if not self.training or not self.rotation_degrees:
            return 0.0
        return random.Random(seed).uniform(-self.rotation_degrees, self.rotation_degrees)

    def __call__(self, image: Image.Image, *, rotation_seed: int = 42) -> torch.Tensor:
        image = ImageOps.exif_transpose(image).convert("RGB")
        angle = self.rotation_angle(rotation_seed)
        if angle:
            image = image.rotate(
                angle,
                resample=Image.Resampling.BICUBIC,
                expand=True,
                fillcolor=(255, 255, 255),
            )

        width, height = image.size
        scale = min(IMAGE_SIZE / width, IMAGE_SIZE / height)
        resized_size = (
            max(1, round(width * scale)),
            max(1, round(height * scale)),
        )
        resized = image.resize(resized_size, Image.Resampling.LANCZOS)
        canvas = Image.new("RGB", (IMAGE_SIZE, IMAGE_SIZE), (255, 255, 255))
        offset = ((IMAGE_SIZE - resized.width) // 2, (IMAGE_SIZE - resized.height) // 2)
        canvas.paste(resized, offset)

        tensor = TF.to_tensor(canvas)
        return TF.normalize(tensor, self.mean, self.std)


class SmartPlayImageDataset(Dataset[dict[str, Any]]):
    """One activity and one existing train/val/test CSV per dataset instance."""

    def __init__(
        self,
        split_csv: str | Path,
        activity: str,
        *,
        root_dir: str | Path = PROJECT_ROOT,
        backbone: str = "resnet18",
        rotation_degrees: float = 0.0,
        seed: int = 42,
    ) -> None:
        if activity not in ACTIVITY_FACTORS:
            raise ValueError(f"Unsupported activity: {activity}")
        self.split_csv = Path(split_csv).resolve()
        self.split = self.split_csv.stem
        if self.split not in {"train", "val", "test"}:
            raise ValueError("split_csv must be a train.csv, val.csv, or test.csv file")
        self.activity = activity
        self.root_dir = Path(root_dir).resolve()
        self.factors = ACTIVITY_FACTORS[activity]
        self.seed = seed
        self.epoch = 0
        self.preprocess = ArtworkPreprocessor(
            backbone,
            training=self.split == "train",
            rotation_degrees=rotation_degrees,
        )
        with self.split_csv.open("r", newline="", encoding="utf-8-sig") as source:
            self.rows = list(csv.DictReader(source))
        required = {"student_id", "image_id", "image_path", *self.factors}
        if self.rows and not required.issubset(self.rows[0]):
            raise ValueError(f"{self.split_csv} is missing required columns: {sorted(required - set(self.rows[0]))}")
        if not self.rows:
            raise ValueError(f"Dataset split is empty: {self.split_csv}")
        for row in self.rows:
            if any(row.get(factor) not in {"1", "2", "3", "4"} for factor in self.factors):
                raise ValueError(f"Invalid rubric target in {self.split_csv}")
            if not (self.root_dir / row["image_path"]).is_file():
                raise FileNotFoundError(self.root_dir / row["image_path"])

    def set_epoch(self, epoch: int) -> None:
        """Vary the reproducible training-only augmentation between epochs."""
        self.epoch = int(epoch)

    def __len__(self) -> int:
        return len(self.rows)

    def __getitem__(self, index: int) -> dict[str, Any]:
        row = self.rows[index]
        image_path = self.root_dir / row["image_path"]
        try:
            with Image.open(image_path) as source:
                image = self.preprocess(
                    source,
                    rotation_seed=self.seed + self.epoch * len(self) + index,
                )
        except (OSError, ValueError) as exc:
            raise RuntimeError(f"Could not preprocess image {row['image_id']}") from exc

        target = torch.tensor([int(row[factor]) for factor in self.factors], dtype=torch.long)
        return {
            "image": image,
            "target": target,
            "student_id": row["student_id"],
            "image_id": row["image_id"],
            "activity": self.activity,
            "activity_type": row.get("activity_type", ""),
            "activity_id": row.get("activity_id", ""),
        }


def _seed_worker(worker_id: int) -> None:
    worker_seed = torch.initial_seed() % (2**32)
    random.seed(worker_seed)
    np.random.seed(worker_seed)


def make_data_loader(
    dataset: SmartPlayImageDataset,
    *,
    batch_size: int = 8,
    seed: int = 42,
    num_workers: int = 0,
) -> DataLoader[dict[str, Any]]:
    """Build a reproducible loader; only training data is shuffled."""
    if batch_size < 1:
        raise ValueError("batch_size must be at least 1")
    if num_workers < 0:
        raise ValueError("num_workers cannot be negative")
    generator = torch.Generator().manual_seed(seed)
    return DataLoader(
        dataset,
        batch_size=batch_size,
        shuffle=dataset.split == "train",
        num_workers=num_workers,
        pin_memory=torch.cuda.is_available(),
        worker_init_fn=_seed_worker if num_workers else None,
        generator=generator,
        drop_last=False,
    )
