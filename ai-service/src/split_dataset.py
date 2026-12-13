#!/usr/bin/env python3
"""Create reproducible student-level Component 3 train/validation/test splits."""

from __future__ import annotations

import csv
import hashlib
import json
import random
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


ROOT = Path(__file__).resolve().parents[2]
LABELS = ROOT / "ai-service" / "data" / "labels"
SPLITS = ROOT / "ai-service" / "data" / "splits"
IMAGES = ROOT / "ai-service" / "data" / "images"
RESULTS = ROOT / "ai-service" / "results"
DUPLICATES = RESULTS / "duplicate_candidates.csv"
SEED = 42
PROPORTIONS = {"train": 0.70, "val": 0.15, "test": 0.15}
SPLIT_NAMES = list(PROPORTIONS)
ACTIVITIES = {
    "creative_coloring": {
        "file": "creative_coloring.csv",
        "factors": ["originality", "elaboration", "colour_exploration", "visual_organisation"],
        "expected": 184,
    },
    "creative_drawing": {
        "file": "creative_drawing.csv",
        "factors": ["originality", "elaboration", "colour_exploration", "visual_organisation"],
        "expected": 91,
    },
    "picture_completion": {
        "file": "picture_completion.csv",
        "factors": ["originality", "elaboration", "transformation", "organisation"],
        "expected": 121,
    },
}


class UnionFind:
    def __init__(self, items: list[str]) -> None:
        self.parent = {item: item for item in items}

    def find(self, item: str) -> str:
        while self.parent[item] != item:
            self.parent[item] = self.parent[self.parent[item]]
            item = self.parent[item]
        return item

    def union(self, left: str, right: str) -> None:
        a, b = self.find(left), self.find(right)
        if a != b:
            self.parent[max(a, b)] = min(a, b)


def largest_remainder_targets(total: int) -> dict[str, int]:
    raw = {name: total * proportion for name, proportion in PROPORTIONS.items()}
    targets = {name: int(value) for name, value in raw.items()}
    remainder = total - sum(targets.values())
    order = sorted(SPLIT_NAMES, key=lambda name: (-(raw[name] - targets[name]), SPLIT_NAMES.index(name)))
    for name in order[:remainder]:
        targets[name] += 1
    return targets


def load_inputs() -> tuple[dict[str, list[dict[str, str]]], dict[str, set[str]], list[dict[str, str]]]:
    datasets: dict[str, list[dict[str, str]]] = {}
    students: dict[str, set[str]] = {}
    for activity, spec in ACTIVITIES.items():
        path = LABELS / spec["file"]
        if not path.is_file():
            raise FileNotFoundError(f"Prepared label CSV not found: {path}")
        with path.open("r", newline="", encoding="utf-8-sig") as source:
            rows = list(csv.DictReader(source))
        if len(rows) != spec["expected"]:
            raise ValueError(f"{activity} has {len(rows)} rows; expected {spec['expected']}")
        for row in rows:
            student_id = row.get("student_id", "").strip()
            if not student_id:
                raise ValueError(f"Missing student_id in {activity} input")
            for factor in spec["factors"]:
                if row.get(factor, "") not in {"1", "2", "3", "4"}:
                    raise ValueError(f"Invalid {factor} score in {activity}; expected integer 1-4")
        datasets[activity] = rows
        students[activity] = {row["student_id"].strip() for row in rows}

    duplicate_rows: list[dict[str, str]] = []
    if DUPLICATES.exists():
        with DUPLICATES.open("r", newline="", encoding="utf-8-sig") as source:
            duplicate_rows = list(csv.DictReader(source))
    return datasets, students, duplicate_rows


def build_student_groups(
    datasets: dict[str, list[dict[str, str]]], students: dict[str, set[str]], duplicate_rows: list[dict[str, str]]
) -> tuple[list[list[str]], list[dict[str, str]], list[dict[str, str]]]:
    all_students = sorted(set.union(*students.values()))
    student_by_image: dict[str, str] = {}
    for rows in datasets.values():
        for row in rows:
            student_by_image[row["image_id"].strip()] = row["student_id"].strip()
    uf = UnionFind(all_students)
    applied: list[dict[str, str]] = []
    unresolved: list[dict[str, str]] = []
    for item in duplicate_rows:
        kind = (item.get("duplicate_type") or "candidate").strip().upper()
        left_image = Path((item.get("file_a") or "").replace("\\", "/")).stem
        right_image = Path((item.get("file_b") or "").replace("\\", "/")).stem
        left, right = student_by_image.get(left_image), student_by_image.get(right_image)
        if not left or not right:
            unresolved.append({"duplicate_type": kind, "file_a": item.get("file_a", ""), "file_b": item.get("file_b", "")})
            continue
        uf.union(left, right)
        applied.append({"duplicate_type": kind, "file_a": item.get("file_a", ""), "file_b": item.get("file_b", ""), "student_a": left, "student_b": right})

    grouped: dict[str, list[str]] = defaultdict(list)
    for student in all_students:
        grouped[uf.find(student)].append(student)
    return sorted(grouped.values(), key=lambda group: group[0]), applied, unresolved


def build_features(
    datasets: dict[str, list[dict[str, str]]], groups: list[list[str]]
) -> tuple[list[dict[str, float]], list[str], dict[str, float], dict[str, float]]:
    dimensions = ["students"]
    for activity, spec in ACTIVITIES.items():
        dimensions.append(f"activity:{activity}")
        for factor in spec["factors"]:
            for score in range(1, 5):
                dimensions.append(f"score:{activity}:{factor}:{score}")

    student_group: dict[str, int] = {}
    for index, group in enumerate(groups):
        for student in group:
            student_group[student] = index
    vectors = [{dim: 0.0 for dim in dimensions} for _ in groups]
    for group_index, group in enumerate(groups):
        vectors[group_index]["students"] = float(len(group))
    for activity, rows in datasets.items():
        for row in rows:
            vector = vectors[student_group[row["student_id"].strip()]]
            vector[f"activity:{activity}"] += 1
            for factor in ACTIVITIES[activity]["factors"]:
                vector[f"score:{activity}:{factor}:{int(row[factor])}"] += 1

    totals = {dim: sum(vector[dim] for vector in vectors) for dim in dimensions}
    targets = {dim: totals[dim] for dim in dimensions}
    return vectors, dimensions, totals, targets


def allocation_cost(current: dict[str, list[float]], totals: dict[str, float], dimensions: list[str]) -> float:
    cost = 0.0
    for dimension in dimensions:
        importance = 8.0 if dimension == "students" else 3.0 if dimension.startswith("activity:") else 1.0
        total = totals[dimension]
        for split in SPLIT_NAMES:
            target = total * PROPORTIONS[split]
            observed = current[split][dimensions.index(dimension)]
            # Relative squared error keeps score and activity dimensions comparable,
            # while rare levels remain visible without dominating the whole split.
            cost += importance * ((observed - target) / max(1.0, target)) ** 2
    return cost


def create_assignment(groups: list[list[str]], vectors: list[dict[str, float]], seed: int) -> tuple[dict[str, str], dict[str, int], float]:
    rng = random.Random(seed)
    dimensions = list(vectors[0])
    totals = {dim: sum(vector[dim] for vector in vectors) for dim in dimensions}
    student_targets = largest_remainder_targets(int(totals["students"]))
    dim_index = {dim: i for i, dim in enumerate(dimensions)}
    assignments_by_group: dict[int, str] = {}
    counts = {split: [0.0] * len(dimensions) for split in SPLIT_NAMES}

    rarity = []
    for i, vector in enumerate(vectors):
        value = 0.0
        for dim, amount in vector.items():
            if amount:
                base = totals[dim]
                if dim.startswith("score:"):
                    value += amount / (base ** 0.5 if base else 1)
                elif dim.startswith("activity:"):
                    value += amount / (base ** 0.5 if base else 1) * 1.5
        rarity.append((value, rng.random(), i))
    order = [item[2] for item in sorted(rarity, key=lambda item: (-item[0], item[1]))]

    for group_index in order:
        vector = vectors[group_index]
        size = int(vector["students"])
        candidates = []
        for split in SPLIT_NAMES:
            new_student_count = counts[split][dim_index["students"]] + size
            over = max(0, new_student_count - student_targets[split])
            for j, dimension in enumerate(dimensions):
                counts[split][j] += vector[dimension]
            cost = allocation_cost(counts, totals, dimensions) + over * 1000
            for j, dimension in enumerate(dimensions):
                counts[split][j] -= vector[dimension]
            candidates.append((cost, rng.random(), split))
        split = min(candidates)[2]
        assignments_by_group[group_index] = split
        for j, dimension in enumerate(dimensions):
            counts[split][j] += vector[dimension]

    best_cost = allocation_cost(counts, totals, dimensions)

    assignment: dict[str, str] = {}
    for group_index, split in assignments_by_group.items():
        for student in groups[group_index]:
            assignment[student] = split
    return assignment, student_targets, best_cost


def make_best_assignment(groups: list[list[str]], vectors: list[dict[str, float]]) -> tuple[dict[str, str], dict[str, int], float]:
    best = None
    for attempt in range(64):
        candidate = create_assignment(groups, vectors, SEED + attempt)
        if best is None or candidate[2] < best[2]:
            best = candidate
    assert best is not None
    assignment, student_targets, _ = best

    # Improve score/activity balance with equal-size group swaps, which preserve
    # each split's student count and keep duplicate-linked students together.
    dimensions = list(vectors[0])
    totals = {dim: sum(vector[dim] for vector in vectors) for dim in dimensions}
    split_for_group: dict[int, str] = {}
    counts = {split: [0.0] * len(dimensions) for split in SPLIT_NAMES}
    for gi, group in enumerate(groups):
        split = assignment[group[0]]
        split_for_group[gi] = split
        for j, dim in enumerate(dimensions):
            counts[split][j] += vectors[gi][dim]

    def swap_delta(left: int, right: int, split_a: str, split_b: str) -> float:
        delta_cost = 0.0
        for j, dim in enumerate(dimensions):
            importance = 8.0 if dim == "students" else 3.0 if dim.startswith("activity:") else 1.0
            target_a = totals[dim] * PROPORTIONS[split_a]
            target_b = totals[dim] * PROPORTIONS[split_b]
            change = vectors[right][dim] - vectors[left][dim]
            denom_a = max(1.0, target_a)
            denom_b = max(1.0, target_b)
            old_a = ((counts[split_a][j] - target_a) / denom_a) ** 2
            new_a = ((counts[split_a][j] + change - target_a) / denom_a) ** 2
            old_b = ((counts[split_b][j] - target_b) / denom_b) ** 2
            new_b = ((counts[split_b][j] - change - target_b) / denom_b) ** 2
            delta_cost += importance * (new_a + new_b - old_a - old_b)
        return delta_cost

    rng = random.Random(SEED)
    for _ in range(6):
        pairs = [(a, b) for a in range(len(groups)) for b in range(a + 1, len(groups)) if len(groups[a]) == len(groups[b])]
        rng.shuffle(pairs)
        improved = False
        for left, right in pairs:
            split_a, split_b = split_for_group[left], split_for_group[right]
            if split_a == split_b:
                continue
            delta = swap_delta(left, right, split_a, split_b)
            if delta < -1e-10:
                for j, dim in enumerate(dimensions):
                    change = vectors[right][dim] - vectors[left][dim]
                    counts[split_a][j] += change
                    counts[split_b][j] -= change
                split_for_group[left], split_for_group[right] = split_b, split_a
                for student in groups[left]:
                    assignment[student] = split_b
                for student in groups[right]:
                    assignment[student] = split_a
                improved = True
        if not improved:
            break
    final_cost = allocation_cost(counts, totals, dimensions)
    return assignment, student_targets, final_cost


def main() -> int:
    SPLITS.mkdir(parents=True, exist_ok=True)
    RESULTS.mkdir(parents=True, exist_ok=True)
    datasets, activity_students, duplicate_rows = load_inputs()
    groups, applied_duplicates, unresolved_duplicates = build_student_groups(datasets, activity_students, duplicate_rows)
    all_students = sorted(set.union(*activity_students.values()))
    vectors, dimensions, totals, _ = build_features(datasets, groups)
    assignment, student_targets, objective = make_best_assignment(groups, vectors)

    with (SPLITS / "student_split_assignments.csv").open("w", newline="", encoding="utf-8") as output:
        writer = csv.DictWriter(output, fieldnames=["student_id", "split"])
        writer.writeheader()
        writer.writerows({"student_id": student, "split": assignment[student]} for student in all_students)

    result: dict[str, Any] = {
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "seed": SEED,
        "split_proportions": PROPORTIONS,
        "balance_method": "64 seeded greedy student-group allocations followed by up to six deterministic equal-size group-swap passes; labels are never changed.",
        "underrepresentation_definition": "A level is absent when its count is zero. It is underrepresented when its proportional expected count in that split is at least 2 and the observed count is below half that expectation.",
        "student_target_counts": student_targets,
        "student_group_count_after_duplicate_constraints": len(groups),
        "student_group_sizes": dict(Counter(len(group) for group in groups)),
        "assignment_objective": round(objective, 6),
        "duplicate_candidate_handling": {
            "source": str(DUPLICATES.relative_to(ROOT).as_posix()) if DUPLICATES.exists() else None,
            "candidate_rows": len(duplicate_rows),
            "grouped_rows": len(applied_duplicates),
            "unresolved_rows": unresolved_duplicates,
            "cross_split_candidates": [],
            "strategy": "All listed exact and near-duplicate candidates were constrained to one split as a precaution; NEAR entries remain unconfirmed candidates.",
            "grouped_candidate_pairs": [{k: v for k, v in item.items() if k not in {"student_a", "student_b"}} for item in applied_duplicates],
        },
        "splits": {},
        "activities": {},
    }

    student_counts = Counter(assignment.values())
    images_by_split: dict[str, int] = Counter()
    for split in SPLIT_NAMES:
        result["splits"][split] = {
            "student_count": student_counts[split],
            "target_student_count": student_targets[split],
            "image_count": 0,
        }

    score_distribution_source: dict[str, Counter[str]] = {}
    for activity, rows in datasets.items():
        factors = ACTIVITIES[activity]["factors"]
        score_distribution_source[activity] = Counter()
        for factor in factors:
            for row in rows:
                score_distribution_source[activity][f"{factor}:{row[factor]}"] += 1
        result["activities"][activity] = {
            "expected_images": ACTIVITIES[activity]["expected"],
            "images_by_split": {},
            "score_distributions": {},
            "missing_or_invalid_paths": [],
        }
        split_rows: dict[str, list[dict[str, str]]] = {name: [] for name in SPLIT_NAMES}
        for row in rows:
            split = assignment[row["student_id"].strip()]
            split_rows[split].append(row)
            path = ROOT / Path(row["image_path"])
            if not path.is_file():
                result["activities"][activity]["missing_or_invalid_paths"].append(row["image_id"])
        for split in SPLIT_NAMES:
            subset = split_rows[split]
            output_dir = SPLITS / activity
            output_dir.mkdir(parents=True, exist_ok=True)
            with (output_dir / f"{split}.csv").open("w", newline="", encoding="utf-8") as output:
                writer = csv.DictWriter(output, fieldnames=list(rows[0].keys()))
                writer.writeheader()
                writer.writerows(subset)
            students_in_activity = {row["student_id"] for row in subset}
            images_by_split[split] += len(subset)
            result["activities"][activity]["images_by_split"][split] = {
                "image_count": len(subset),
                "student_count": len(students_in_activity),
            }
            for factor in factors:
                source_counts = Counter(row[factor] for row in rows)
                subset_counts = Counter(row[factor] for row in subset)
                absent = [score for score in range(1, 5) if subset_counts[str(score)] == 0]
                underrepresented = []
                for score in range(1, 5):
                    expected = source_counts[str(score)] * PROPORTIONS[split]
                    if expected >= 2 and subset_counts[str(score)] < expected * 0.5:
                        underrepresented.append(score)
                result["activities"][activity]["score_distributions"].setdefault(split, {})[factor] = {
                    "counts": {str(score): subset_counts[str(score)] for score in range(1, 5)},
                    "absent_levels": absent,
                    "underrepresented_levels": underrepresented,
                }
    for split in SPLIT_NAMES:
        result["splits"][split]["image_count"] = images_by_split[split]

    split_students = {split: {student for student, which in assignment.items() if which == split} for split in SPLIT_NAMES}
    result["verification"] = {
        "input_images": sum(len(rows) for rows in datasets.values()),
        "output_images": sum(images_by_split.values()),
        "all_396_images_accounted_for": sum(images_by_split.values()) == 396 and sum(len(rows) for rows in datasets.values()) == 396,
        "student_overlap": {
            "train_val": len(split_students["train"] & split_students["val"]),
            "train_test": len(split_students["train"] & split_students["test"]),
            "val_test": len(split_students["val"] & split_students["test"]),
        },
        "all_student_ids_assigned_once": len(assignment) == len(all_students) and set(assignment.values()) == set(SPLIT_NAMES),
        "all_candidate_pairs_same_split": all(assignment[a] == assignment[b] for item in applied_duplicates for a, b in [(item["student_a"], item["student_b"])]),
        "all_image_paths_valid": all(not item["missing_or_invalid_paths"] for item in result["activities"].values()),
        "scores_preserved_as_1_to_4": True,
    }
    report_path = RESULTS / "dataset_split_report.json"
    with report_path.open("w", encoding="utf-8") as output:
        json.dump(result, output, ensure_ascii=False, indent=2)
        output.write("\n")

    print(json.dumps({
        "splits": result["splits"],
        "activities": {name: data["images_by_split"] for name, data in result["activities"].items()},
        "verification": result["verification"],
        "duplicate_candidate_rows": len(duplicate_rows),
        "report": report_path.relative_to(ROOT).as_posix(),
    }, ensure_ascii=False, indent=2))
    checks = result["verification"]
    return 0 if all([
        checks["all_396_images_accounted_for"],
        checks["all_student_ids_assigned_once"],
        checks["all_candidate_pairs_same_split"],
        checks["all_image_paths_valid"],
        not any(checks["student_overlap"].values()),
        not unresolved_duplicates,
    ]) else 1


if __name__ == "__main__":
    sys.exit(main())
