#!/usr/bin/env python3
"""Read-only quality screening for SmartPlay C3 image datasets."""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image, ImageOps, UnidentifiedImageError

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_DATASET = ROOT / "ai-service" / "data" / "images"
DEFAULT_REPORTS = ROOT / "ai-service" / "results"
EXPECTED = {"creative_coloring": 184, "creative_drawing": 91, "picture_completion": 121}
CATEGORY_CODES = {"creative_coloring": "CC", "creative_drawing": "CD", "picture_completion": "PC"}
IMAGE_SUFFIXES = {".jpg", ".jpeg", ".png", ".bmp", ".tif", ".tiff", ".webp", ".gif"}
FILENAME_PATTERN = re.compile(r"^S(?P<student_id>\d{3,})_(?P<category>CC|CD|PC)(?P<activity>\d{2,})\.(?P<ext>jpe?g|png|bmp|tiff?|webp|gif)$", re.IGNORECASE)
STUDENT_ID_PATTERN = re.compile(r"(?<![A-Za-z0-9])(?P<id>S\d{3,})(?![A-Za-z0-9])", re.IGNORECASE)


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def make_phash(image: Image.Image) -> str:
    gray = ImageOps.grayscale(image)
    gray = gray.resize((32, 32), Image.Resampling.LANCZOS)
    pixels = np.asarray(gray, dtype=np.float32)
    coefficients = cv2.dct(pixels)[:8, :8]
    values = coefficients.flatten()
    median = float(np.median(values[1:]))
    bits = 0
    for value in values:
        bits = (bits << 1) | int(value > median)
    return f"{bits:016x}"


def hamming_distance(first: str, second: str) -> int:
    return (int(first, 16) ^ int(second, 16)).bit_count()


def analyze_image(path: Path, category: str, args: argparse.Namespace) -> dict[str, Any]:
    relative = path.relative_to(args.dataset).as_posix()
    record: dict[str, Any] = {
        "file": relative,
        "category": category,
        "filename": path.name,
        "extension": path.suffix.lower(),
        "file_size_bytes": path.stat().st_size,
        "width": "",
        "height": "",
        "oriented_width": "",
        "oriented_height": "",
        "format": "",
        "sha256": "",
        "perceptual_hash": "",
        "blur_laplacian_variance": "",
        "brightness_mean_0_255": "",
        "exif_orientation": "",
        "exif_orientation_ok": "",
        "candidate_student_id": "",
        "filename_pattern_ok": False,
        "filename_category_code_ok": False,
        "classification": "INVALID",
        "issues": [],
    }
    match = FILENAME_PATTERN.fullmatch(path.name)
    if match:
        record["filename_pattern_ok"] = True
        record["candidate_student_id"] = match.group("student_id")
        record["filename_category_code_ok"] = match.group("category").upper() == CATEGORY_CODES[category]
        if not record["filename_category_code_ok"]:
            record["issues"].append("filename_category_code_mismatch")
    else:
        id_match = STUDENT_ID_PATTERN.search(path.stem)
        if id_match:
            record["candidate_student_id"] = id_match.group("id").upper()
        record["issues"].append("filename_pattern_inconsistent")

    try:
        with Image.open(path) as image:
            image.verify()
        with Image.open(path) as image:
            image.load()
            record["format"] = image.format or ""
            record["width"], record["height"] = image.size
            exif = image.getexif()
            orientation = exif.get(274, 1)
            record["exif_orientation"] = orientation
            record["exif_orientation_ok"] = orientation == 1
            oriented = ImageOps.exif_transpose(image).convert("RGB")
            record["oriented_width"], record["oriented_height"] = oriented.size
            gray = np.asarray(ImageOps.grayscale(oriented), dtype=np.uint8)
            record["brightness_mean_0_255"] = round(float(gray.mean()), 3)
            record["blur_laplacian_variance"] = round(float(cv2.Laplacian(gray, cv2.CV_64F).var()), 3)
            record["perceptual_hash"] = make_phash(oriented)
            record["sha256"] = sha256_file(path)
    except (OSError, ValueError, UnidentifiedImageError, cv2.error) as error:
        record["issues"].append(f"unreadable_image:{type(error).__name__}")
        record["classification"] = "INVALID"
        return record

    if record["exif_orientation"] not in range(1, 9):
        record["issues"].append("invalid_exif_orientation")
    elif record["exif_orientation"] != 1:
        record["issues"].append("exif_orientation_requires_transform")
    if record["oriented_width"] < args.min_width or record["oriented_height"] < args.min_height:
        record["issues"].append("below_minimum_resolution")
    if record["blur_laplacian_variance"] < args.min_blur:
        record["issues"].append("potentially_blurry")
    brightness = record["brightness_mean_0_255"]
    if brightness < args.min_brightness:
        record["issues"].append("potentially_underexposed")
    elif brightness > args.max_brightness:
        record["issues"].append("potentially_overexposed")
    if record["issues"]:
        record["classification"] = "REVIEW"
    else:
        record["classification"] = "PASS"
    return record


def write_csv(path: Path, rows: list[dict[str, Any]], fields: list[str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8-sig") as stream:
        writer = csv.DictWriter(stream, fieldnames=fields, extrasaction="ignore")
        writer.writeheader()
        for row in rows:
            output = dict(row)
            if isinstance(output.get("issues"), list):
                output["issues"] = ";".join(output["issues"])
            writer.writerow(output)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", type=Path, default=DEFAULT_DATASET, help="Root containing the three category folders")
    parser.add_argument("--reports", type=Path, default=DEFAULT_REPORTS, help="Local output directory for audit reports")
    parser.add_argument("--min-width", type=int, default=128, help="Screening threshold for oriented width in pixels")
    parser.add_argument("--min-height", type=int, default=128, help="Screening threshold for oriented height in pixels")
    parser.add_argument("--min-blur", type=float, default=50.0, help="Review images below this Laplacian variance")
    parser.add_argument("--min-brightness", type=float, default=45.0, help="Review images below this mean gray level (0-255)")
    parser.add_argument("--max-brightness", type=float, default=210.0, help="Review images above this mean gray level (0-255)")
    parser.add_argument("--near-hamming", type=int, default=6, help="Maximum 64-bit pHash Hamming distance for near-duplicate candidates")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    args.dataset = args.dataset.resolve()
    args.reports = args.reports.resolve()
    if not args.dataset.is_dir():
        print(f"Dataset directory not found: {args.dataset}", file=sys.stderr)
        return 2
    if args.min_width < 1 or args.min_height < 1 or args.min_blur < 0 or args.near_hamming < 0:
        print("Thresholds must be non-negative and dimensions must be positive.", file=sys.stderr)
        return 2
    if not 0 <= args.min_brightness <= args.max_brightness <= 255:
        print("Brightness thresholds must satisfy 0 <= min <= max <= 255.", file=sys.stderr)
        return 2

    records: list[dict[str, Any]] = []
    category_summary: dict[str, Any] = {}
    for category, expected_count in EXPECTED.items():
        folder = args.dataset / category
        files = sorted((p for p in folder.rglob("*") if p.is_file() and p.suffix.lower() in IMAGE_SUFFIXES), key=lambda p: p.as_posix().casefold()) if folder.is_dir() else []
        category_records = [analyze_image(path, category, args) for path in files]
        records.extend(category_records)
        category_summary[category] = {
            "expected_images": expected_count,
            "actual_images": len(files),
            "count_matches_expected": len(files) == expected_count,
            "classification_counts": dict(Counter(item["classification"] for item in category_records)),
            "missing_category_directory": not folder.is_dir(),
        }

    hash_groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    valid_records = [item for item in records if item["sha256"]]
    for item in valid_records:
        hash_groups[item["sha256"]].append(item)
    duplicate_rows: list[dict[str, Any]] = []
    duplicate_files: set[str] = set()
    exact_groups = 0
    for digest, group in hash_groups.items():
        if len(group) > 1:
            exact_groups += 1
            group = sorted(group, key=lambda item: item["file"].casefold())
            for index, first in enumerate(group):
                duplicate_files.add(first["file"])
                for second in group[index + 1:]:
                    duplicate_rows.append({"duplicate_type": "EXACT", "file_a": first["file"], "file_b": second["file"], "sha256_a": digest, "sha256_b": digest, "perceptual_distance": 0})

    near_pairs = 0
    for index, first in enumerate(valid_records):
        for second in valid_records[index + 1:]:
            if first["sha256"] == second["sha256"]:
                continue
            distance = hamming_distance(first["perceptual_hash"], second["perceptual_hash"])
            if distance <= args.near_hamming:
                near_pairs += 1
                duplicate_rows.append({"duplicate_type": "NEAR", "file_a": first["file"], "file_b": second["file"], "sha256_a": first["sha256"], "sha256_b": second["sha256"], "perceptual_distance": distance})

    # Duplicates are screening concerns and do not silently invalidate images.
    for item in records:
        if item["file"] in duplicate_files:
            item["issues"].append("exact_duplicate_candidate")
            if item["classification"] == "PASS":
                item["classification"] = "REVIEW"
    for pair in duplicate_rows:
        if pair["duplicate_type"] == "NEAR":
            for name in (pair["file_a"], pair["file_b"]):
                item = next((candidate for candidate in records if candidate["file"] == name), None)
                if item is not None:
                    item["issues"].append("near_duplicate_candidate")
                    if item["classification"] == "PASS":
                        item["classification"] = "REVIEW"

    count_mismatches = {category: {"expected": info["expected_images"], "actual": info["actual_images"]} for category, info in category_summary.items() if not info["count_matches_expected"]}
    mismatch_categories = set(count_mismatches)
    if mismatch_categories:
        for item in records:
            if item["category"] in mismatch_categories:
                item["issues"].append("category_count_mismatch")
                if item["classification"] == "PASS":
                    item["classification"] = "REVIEW"

    ids_by_category: dict[str, set[str]] = defaultdict(set)
    for item in records:
        if item["candidate_student_id"]:
            ids_by_category[item["category"]].add(item["candidate_student_id"])
    id_sequences: dict[str, dict[str, Any]] = {}
    for category, identifiers in ids_by_category.items():
        numeric_ids = sorted(int(identifier) for identifier in identifiers if identifier.isdigit())
        missing_ids = []
        if numeric_ids:
            observed = set(numeric_ids)
            missing_ids = [number for number in range(numeric_ids[0], numeric_ids[-1] + 1) if number not in observed]
        id_sequences[category] = {
            "minimum_observed_id": numeric_ids[0] if numeric_ids else None,
            "maximum_observed_id": numeric_ids[-1] if numeric_ids else None,
            "unique_numeric_id_count": len(numeric_ids),
            "candidate_missing_ids_within_observed_range": [f"S{number:03d}" for number in missing_ids],
            "candidate_missing_id_count": len(missing_ids),
            "interpretation": "A sequence gap is a filename-level candidate only; confirm against the dataset manifest before treating it as a missing image.",
        }
    filename_issues = [item for item in records if not item["filename_pattern_ok"] or not item["filename_category_code_ok"]]
    review_rows = [item for item in records if item["classification"] in {"REVIEW", "INVALID"}]
    category_summary = {
        category: {
            **info,
            "classification_counts": dict(Counter(item["classification"] for item in records if item["category"] == category)),
            "candidate_student_id_count": len(ids_by_category[category]),
            "filename_pattern_issue_count": sum(1 for item in filename_issues if item["category"] == category),
            "exact_duplicate_image_count": sum(1 for item in records if item["category"] == category and item["file"] in duplicate_files),
            "near_duplicate_pair_count": sum(1 for pair in duplicate_rows if pair["duplicate_type"] == "NEAR" and (pair["file_a"].startswith(category + "/") or pair["file_b"].startswith(category + "/"))),
        }
        for category, info in category_summary.items()
    }

    inventory_fields = ["file", "category", "filename", "extension", "file_size_bytes", "width", "height", "oriented_width", "oriented_height", "format", "sha256", "perceptual_hash", "blur_laplacian_variance", "brightness_mean_0_255", "exif_orientation", "exif_orientation_ok", "candidate_student_id", "filename_pattern_ok", "filename_category_code_ok", "classification", "issues"]
    write_csv(args.reports / "dataset_inventory.csv", records, inventory_fields)
    write_csv(args.reports / "duplicate_candidates.csv", duplicate_rows, ["duplicate_type", "file_a", "file_b", "sha256_a", "sha256_b", "perceptual_distance"])
    write_csv(args.reports / "manual_review_required.csv", review_rows, inventory_fields)

    classification_counts = Counter(item["classification"] for item in records)
    report = {
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "dataset_root": str(args.dataset),
        "report_root": str(args.reports),
        "expected_total_images": sum(EXPECTED.values()),
        "actual_total_images": len(records),
        "total_count_matches_expected": len(records) == sum(EXPECTED.values()) and not count_mismatches,
        "classification_counts": dict(classification_counts),
        "category_summary": category_summary,
        "quality_thresholds": {
            "min_width_pixels": args.min_width,
            "min_height_pixels": args.min_height,
            "min_laplacian_variance": args.min_blur,
            "min_mean_brightness_0_255": args.min_brightness,
            "max_mean_brightness_0_255": args.max_brightness,
            "near_duplicate_phash_hamming_distance": args.near_hamming,
            "thresholds_are_screening_criteria": True,
        },
        "read_errors": [{"file": item["file"], "issues": item["issues"]} for item in records if item["classification"] == "INVALID"],
        "exact_duplicate_groups": exact_groups,
        "exact_duplicate_pairs": sum(1 for item in duplicate_rows if item["duplicate_type"] == "EXACT"),
        "near_duplicate_pairs": near_pairs,
        "filename_pattern_issue_count": len(filename_issues),
        "candidate_filename_sequence_gaps": id_sequences,
        "candidate_student_ids": {category: sorted(values) for category, values in ids_by_category.items()},
        "filename_pattern": "S<3+ digits>_<CC|CD|PC><2+ digits>.<image extension>",
        "missing_or_inconsistent_files": [{"file": item["file"], "category": item["category"], "issues": item["issues"]} for item in filename_issues],
        "classification_policy": {"PASS": "Readable and no configured screening concerns", "REVIEW": "Readable but one or more screening or filename concerns; human review required", "INVALID": "Image could not be fully decoded"},
    }
    args.reports.mkdir(parents=True, exist_ok=True)
    with (args.reports / "dataset_quality_report.json").open("w", encoding="utf-8") as stream:
        json.dump(report, stream, indent=2, ensure_ascii=False)
        stream.write("\n")

    print(json.dumps({"actual_total_images": len(records), "expected_total_images": sum(EXPECTED.values()), "count_matches_expected": report["total_count_matches_expected"], "classification_counts": dict(classification_counts), "category_summary": category_summary, "exact_duplicate_groups": exact_groups, "exact_duplicate_pairs": report["exact_duplicate_pairs"], "near_duplicate_pairs": near_pairs, "filename_pattern_issue_count": len(filename_issues), "candidate_missing_id_count_by_category": {category: info["candidate_missing_id_count"] for category, info in id_sequences.items()}, "read_error_count": len(report["read_errors"]), "reports": [str(args.reports / name) for name in ("dataset_inventory.csv", "dataset_quality_report.json", "duplicate_candidates.csv", "manual_review_required.csv")]}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
