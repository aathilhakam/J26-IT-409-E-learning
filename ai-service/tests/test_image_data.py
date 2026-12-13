"""Integration tests against the existing C3 image splits and source images."""

from __future__ import annotations

import sys
import unittest
import csv
from pathlib import Path

import torch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ai-service" / "src"))

from image_data import (  # noqa: E402
    ACTIVITY_FACTORS,
    SUPPORTED_BACKBONES,
    ArtworkPreprocessor,
    SmartPlayImageDataset,
    make_data_loader,
)


EXPECTED = {
    "creative_coloring": {"train": 129, "val": 27, "test": 28},
    "creative_drawing": {"train": 64, "val": 13, "test": 14},
    "picture_completion": {"train": 84, "val": 19, "test": 18},
}


class ImageDataTests(unittest.TestCase):
    def test_nine_splits_images_targets_and_batches(self) -> None:
        assignments = {}
        assignment_path = ROOT / "ai-service" / "data" / "splits" / "student_split_assignments.csv"
        with assignment_path.open("r", newline="", encoding="utf-8-sig") as source:
            expected_assignments = {row["student_id"]: row["split"] for row in csv.DictReader(source)}
        labels_by_activity = {}
        for activity in EXPECTED:
            label_path = ROOT / "ai-service" / "data" / "labels" / f"{activity}.csv"
            with label_path.open("r", newline="", encoding="utf-8-sig") as source:
                labels_by_activity[activity] = {row["image_id"]: row for row in csv.DictReader(source)}
        seen_image_ids = set()
        total = 0
        for activity, split_counts in EXPECTED.items():
            for split, expected_count in split_counts.items():
                csv_path = ROOT / "ai-service" / "data" / "splits" / activity / f"{split}.csv"
                dataset = SmartPlayImageDataset(csv_path, activity, seed=42)
                self.assertEqual(len(dataset), expected_count)
                for row in dataset.rows:
                    image_id = row["image_id"]
                    self.assertNotIn(image_id, seen_image_ids)
                    seen_image_ids.add(image_id)
                    source_row = labels_by_activity[activity][image_id]
                    for factor in ACTIVITY_FACTORS[activity]:
                        self.assertEqual(row[factor], source_row[factor])
                    self.assertEqual(expected_assignments[row["student_id"]], split)
                loader = make_data_loader(dataset, batch_size=8, seed=42)
                seen = 0
                for batch in loader:
                    images, targets = batch["image"], batch["target"]
                    self.assertEqual(tuple(images.shape[1:]), (3, 224, 224))
                    self.assertEqual(tuple(targets.shape[1:]), (4,))
                    self.assertEqual(targets.dtype, torch.long)
                    self.assertTrue(bool(torch.all((targets >= 1) & (targets <= 4))))
                    self.assertTrue(bool(torch.isfinite(images).all()))
                    self.assertTrue(all(item == activity for item in batch["activity"]))
                    for index, image_id in enumerate(batch["image_id"]):
                        student_id = batch["student_id"][index]
                        if student_id in assignments:
                            self.assertEqual(assignments[student_id], split)
                        else:
                            assignments[student_id] = split
                        row = next(item for item in dataset.rows if item["image_id"] == image_id)
                        expected_target = torch.tensor(
                            [int(row[factor]) for factor in ACTIVITY_FACTORS[activity]], dtype=torch.long
                        )
                        self.assertTrue(torch.equal(targets[index], expected_target))
                    seen += len(batch["image_id"])
                self.assertEqual(seen, expected_count)
                total += seen
        self.assertEqual(total, 396)
        self.assertEqual(len(seen_image_ids), 396)
        self.assertEqual(len(assignments), 204)
        self.assertEqual(assignments, expected_assignments)

    def test_validation_and_test_are_deterministic(self) -> None:
        for activity in EXPECTED:
            for split in ("val", "test"):
                dataset = SmartPlayImageDataset(
                    ROOT / "ai-service" / "data" / "splits" / activity / f"{split}.csv", activity
                )
                first = dataset[0]["image"]
                second = dataset[0]["image"]
                self.assertTrue(torch.equal(first, second))

    def test_rotation_is_limited_to_training(self) -> None:
        transform = ArtworkPreprocessor("resnet18", training=True, rotation_degrees=5)
        for seed in range(100):
            self.assertLessEqual(abs(transform.rotation_angle(seed)), 5)
        with self.assertRaises(ValueError):
            ArtworkPreprocessor("resnet18", training=False, rotation_degrees=5)
        with self.assertRaises(ValueError):
            ArtworkPreprocessor("resnet18", training=True, rotation_degrees=5.1)

    def test_supported_backbones_and_tensor_devices(self) -> None:
        self.assertTrue({"resnet18", "efficientnet_b0", "mobilenet_v3"}.issubset(SUPPORTED_BACKBONES))
        for backbone in SUPPORTED_BACKBONES:
            transform = ArtworkPreprocessor(backbone)
            self.assertEqual(transform.mean, (0.485, 0.456, 0.406))
            self.assertEqual(transform.std, (0.229, 0.224, 0.225))
        cpu = torch.ones((2, 3)) + torch.ones((2, 3))
        self.assertTrue(torch.equal(cpu, torch.full((2, 3), 2.0)))
        if torch.cuda.is_available():
            gpu = cpu.to("cuda")
            self.assertEqual(gpu.device.type, "cuda")
            self.assertTrue(torch.equal(gpu.cpu(), cpu))


if __name__ == "__main__":
    unittest.main()
