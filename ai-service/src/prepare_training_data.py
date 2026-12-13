#!/usr/bin/env python3
"""Prepare Component 3 image labels from submitted Label Studio annotations.

The script reads the three local Label Studio JSON exports, extracts submitted
annotation results, maps choice labels to integer rubric scores, verifies image
paths, and writes one CSV per activity plus a validation report. It never edits
the source JSON exports or image files.
"""

from __future__ import annotations

import csv
import json
import re
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any
from urllib.parse import parse_qs, urlparse


ROOT = Path(__file__).resolve().parents[2]
LABELS_DIR = ROOT / "ai-service" / "data" / "labels"
IMAGES_DIR = ROOT / "ai-service" / "data" / "images"
RESULTS_DIR = ROOT / "ai-service" / "results"

ACTIVITIES: dict[str, dict[str, Any]] = {
    "creative_coloring": {
        "title": "Creative Colouring",
        "expected_count": 184,
        "factors": [
            "originality",
            "elaboration",
            "colour_exploration",
            "visual_organisation",
        ],
    },
    "creative_drawing": {
        "title": "Creative Drawing",
        "expected_count": 91,
        "factors": [
            "originality",
            "elaboration",
            "colour_exploration",
            "visual_organisation",
        ],
    },
    "picture_completion": {
        "title": "Picture Completion",
        "expected_count": 121,
        "factors": [
            "originality",
            "elaboration",
            "transformation",
            "organisation",
        ],
    },
}

OUTPUT_FIELDS = {
    "creative_coloring": [
        "student_id",
        "image_id",
        "activity_type",
        "activity_id",
        "image_path",
        "originality",
        "elaboration",
        "colour_exploration",
        "visual_organisation",
        "assessment_comment",
        "evaluator_id",
        "validation_status",
    ],
    "creative_drawing": [
        "student_id",
        "image_id",
        "activity_type",
        "activity_id",
        "image_path",
        "originality",
        "elaboration",
        "colour_exploration",
        "visual_organisation",
        "assessment_comment",
        "evaluator_id",
        "validation_status",
    ],
    "picture_completion": [
        "student_id",
        "image_id",
        "activity_type",
        "activity_id",
        "image_path",
        "originality",
        "elaboration",
        "transformation",
        "organisation",
        "assessment_comment",
        "evaluator_id",
        "validation_status",
    ],
}

SCORE_RE = re.compile(r"^\s*([1-4])(?:\s*[—–-].*)?\s*$")


def text_value(result: dict[str, Any] | None) -> str:
    if not result:
        return ""
    value = result.get("value") or {}
    text = value.get("text", "")
    if isinstance(text, list):
        return str(text[0]).strip() if text else ""
    return str(text).strip() if text is not None else ""


def extract_result_map(annotation: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Return one result per control name; retain the first and report duplicates."""
    mapped: dict[str, dict[str, Any]] = {}
    for item in annotation.get("result") or []:
        name = item.get("from_name")
        if name and name not in mapped:
            mapped[name] = item
    return mapped


def parse_score(result: dict[str, Any] | None) -> tuple[int | None, str | None]:
    if not result:
        return None, "missing"
    if result.get("type") != "choices":
        return None, "wrong_result_type"
    choices = (result.get("value") or {}).get("choices")
    if not isinstance(choices, list) or len(choices) != 1:
        return None, "missing_or_multiple_choices"
    match = SCORE_RE.fullmatch(str(choices[0]))
    if not match:
        return None, "invalid_choice"
    return int(match.group(1)), None


def image_filename(task: dict[str, Any]) -> str:
    data = task.get("data") or {}
    filename = str(data.get("filename") or "").strip()
    image_ref = str(data.get("image") or "").strip()
    if not filename and image_ref:
        parsed = urlparse(image_ref)
        stored = parse_qs(parsed.query).get("d", [""])[0]
        filename = PurePosixPath(stored or parsed.path).name
    return PurePosixPath(filename.replace("\\", "/")).name if filename else ""


def submitted_annotation(task: dict[str, Any]) -> tuple[dict[str, Any] | None, bool]:
    annotations = task.get("annotations") or []
    submitted = [a for a in annotations if not a.get("was_cancelled", False)]
    submitted.sort(key=lambda a: (str(a.get("updated_at") or ""), int(a.get("id") or 0)))
    return (submitted[-1], len(submitted) > 1) if submitted else (None, False)


def prepare_activity(activity: str) -> tuple[list[dict[str, Any]], dict[str, Any], set[str]]:
    spec = ACTIVITIES[activity]
    source_path = LABELS_DIR / f"{activity}.json"
    if not source_path.is_file():
        raise FileNotFoundError(f"Missing Label Studio export: {source_path}")
    with source_path.open("r", encoding="utf-8-sig") as source:
        tasks = json.load(source)
    if not isinstance(tasks, list):
        raise ValueError(f"Expected a task list in {source_path}")

    rows: list[dict[str, Any]] = []
    student_ids: set[str] = set()
    seen_image_ids: Counter[str] = Counter()
    score_counts: dict[str, Counter[str]] = {
        factor: Counter({str(value): 0 for value in range(1, 5)})
        for factor in spec["factors"]
    }
    missing_scores: list[dict[str, str]] = []
    invalid_scores: list[dict[str, str]] = []
    missing_annotations: list[str] = []
    multiple_submissions: list[str] = []
    missing_paths: list[str] = []
    missing_metadata: Counter[str] = Counter()
    path_checks = 0

    for task in tasks:
        data = task.get("data") or {}
        image_id = str(data.get("image_id") or "").strip()
        if image_id:
            seen_image_ids[image_id] += 1
        filename = image_filename(task)
        image_path = IMAGES_DIR / activity / filename if filename else None
        path_checks += 1
        if image_path is None or not image_path.is_file():
            missing_paths.append(image_id or filename or f"task:{task.get('id', 'unknown')}")

        annotation, has_multiple = submitted_annotation(task)
        if annotation is None:
            missing_annotations.append(image_id or filename or f"task:{task.get('id', 'unknown')}")
            result_map: dict[str, dict[str, Any]] = {}
        else:
            result_items = annotation.get("result") or []
            result_names = [r.get("from_name") for r in result_items if r.get("from_name")]
            duplicated_names = {name for name, count in Counter(result_names).items() if count > 1}
            result_map = extract_result_map(annotation)
            if has_multiple or duplicated_names:
                multiple_submissions.append(image_id or filename or f"task:{task.get('id', 'unknown')}")

        row: dict[str, Any] = {
            "student_id": str(data.get("student_id") or "").strip(),
            "image_id": image_id,
            "activity_type": str(data.get("activity_type") or spec["title"]).strip(),
            "activity_id": str(data.get("activity_id") or "").strip(),
            "image_path": image_path.relative_to(ROOT).as_posix() if image_path else "",
        }
        for field in ("student_id", "image_id", "activity_type", "activity_id"):
            if not row[field]:
                missing_metadata[field] += 1

        for factor in spec["factors"]:
            score, issue = parse_score(result_map.get(factor))
            row[factor] = score if score is not None else ""
            if issue == "missing":
                missing_scores.append({"image_id": image_id, "factor": factor})
            elif issue:
                invalid_scores.append({"image_id": image_id, "factor": factor, "issue": issue})
            else:
                score_counts[factor][str(score)] += 1

        row["assessment_comment"] = text_value(result_map.get("teacher_comment"))
        row["evaluator_id"] = text_value(result_map.get("evaluator_id"))
        validation = result_map.get("teacher_validation_status")
        choices = (validation or {}).get("value", {}).get("choices", [])
        row["validation_status"] = str(choices[0]).strip() if choices else ""
        for field in ("assessment_comment", "evaluator_id", "validation_status"):
            if not row[field]:
                missing_metadata[field] += 1

        if row["student_id"]:
            student_ids.add(row["student_id"])
        rows.append(row)

    duplicate_image_ids = sorted(image_id for image_id, count in seen_image_ids.items() if count > 1)
    output_path = LABELS_DIR / f"{activity}.csv"
    with output_path.open("w", newline="", encoding="utf-8") as output:
        writer = csv.DictWriter(output, fieldnames=OUTPUT_FIELDS[activity], extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)

    summary = {
        "title": spec["title"],
        "expected_images": spec["expected_count"],
        "image_count_matches_expected": len(tasks) == spec["expected_count"],
        "export_tasks": len(tasks),
        "rows_written": len(rows),
        "submitted_annotations": len(tasks) - len(missing_annotations),
        "image_paths_checked": path_checks,
        "image_paths_valid": path_checks - len(missing_paths),
        "missing_image_paths": missing_paths,
        "duplicate_image_ids": duplicate_image_ids,
        "unique_student_ids": len(student_ids),
        "missing_scores": {"count": len(missing_scores), "items": missing_scores},
        "invalid_scores": {"count": len(invalid_scores), "items": invalid_scores},
        "score_distributions": {factor: dict(score_counts[factor]) for factor in spec["factors"]},
        "missing_annotations": missing_annotations,
        "multiple_active_annotations_or_duplicate_result_controls": multiple_submissions,
        "missing_metadata_counts": dict(missing_metadata),
    }
    return rows, summary, student_ids


def main() -> int:
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    report: dict[str, Any] = {
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "source": "Submitted Label Studio annotations from the three preserved JSON exports.",
        "score_conversion": "Leading rubric choice value 1-4 converted to integer; no overall score computed.",
        "activities": {},
    }
    all_students: dict[str, set[str]] = {}
    total_expected = sum(spec["expected_count"] for spec in ACTIVITIES.values())
    total_rows = 0

    for activity in ACTIVITIES:
        rows, summary, students = prepare_activity(activity)
        report["activities"][activity] = summary
        all_students[activity] = students
        total_rows += len(rows)

    overlaps: dict[str, list[str]] = defaultdict(list)
    for student_id in sorted(set.union(*all_students.values())):
        memberships = [activity for activity, ids in all_students.items() if student_id in ids]
        if len(memberships) > 1:
            overlaps[" & ".join(memberships)].append(student_id)
    report["student_overlap"] = {
        "overlap_groups": {
            group: {"count": len(ids), "student_ids": ids}
            for group, ids in overlaps.items()
        },
        "unique_students_across_all_activities": len(set.union(*all_students.values())),
    }
    report["totals"] = {
        "expected_images": total_expected,
        "rows_written": total_rows,
        "missing_image_paths": sum(len(x["missing_image_paths"]) for x in report["activities"].values()),
        "missing_scores": sum(x["missing_scores"]["count"] for x in report["activities"].values()),
        "invalid_scores": sum(x["invalid_scores"]["count"] for x in report["activities"].values()),
        "duplicate_image_ids": sum(len(x["duplicate_image_ids"]) for x in report["activities"].values()),
        "activity_count_mismatches": {
            name: {"expected": item["expected_images"], "actual": item["rows_written"]}
            for name, item in report["activities"].items()
            if not item["image_count_matches_expected"]
        },
    }
    report_path = RESULTS_DIR / "dataset_preparation_report.json"
    with report_path.open("w", encoding="utf-8") as output:
        json.dump(report, output, ensure_ascii=False, indent=2)
        output.write("\n")

    print(json.dumps({"activities": {key: {"rows_written": value["rows_written"], "unique_student_ids": value["unique_student_ids"], "missing_paths": len(value["missing_image_paths"]), "missing_scores": value["missing_scores"]["count"], "invalid_scores": value["invalid_scores"]["count"], "duplicate_image_ids": len(value["duplicate_image_ids"])} for key, value in report["activities"].items()}, "student_overlap_groups": {k: v["count"] for k, v in report["student_overlap"]["overlap_groups"].items()}, "totals": report["totals"], "report": report_path.relative_to(ROOT).as_posix()}, ensure_ascii=False, indent=2))
    return 0 if total_rows == total_expected and not report["totals"]["activity_count_mismatches"] else 1


if __name__ == "__main__":
    sys.exit(main())
