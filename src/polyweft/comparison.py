"""Compare replayed polygon pairs without trusting a saved summary or opening scenes."""
import hashlib
import re
from pathlib import Path

from .core import canonical, load_json_file
from .interference import DEFAULT_LIMITS, inspect_surfaces


def _paths(path):
    path = Path(path)
    if path.is_dir():
        return path / "plan.json", path / "inspection.json"
    if path.name == "inspection.json" or path.name.endswith("-inspection.json"):
        prefix = path.name.removesuffix("inspection.json")
        return path.with_name(prefix + "plan.json"), path
    raise ValueError("Expected an inspection directory, inspection.json or NAME-inspection.json")


def _replay(path, captures):
    plan_path, report_path = _paths(path)
    plan = load_json_file(plan_path)
    report = load_json_file(report_path, DEFAULT_LIMITS["max_report_bytes"] + 1)
    if not isinstance(report, dict) or report.get("schema") != "polyweft.inspection.v1":
        raise ValueError("Expected a Polyweft surface inspection")
    if report.get("complete") is not True:
        raise ValueError("Incomplete inspection. Recapture before comparing face pairs.")
    pairs = {}
    try:
        fresh = inspect_surfaces(
            plan, report["decisions"], report["geometry"], report["runtime"],
            report["limits"], pair_kinds=pairs,
        )
    except (KeyError, IndexError, TypeError, ArithmeticError, AttributeError) as exc:
        raise ValueError("Malformed inspection or plan") from exc
    if not fresh["complete"]:
        raise ValueError("Replay incomplete: " + ", ".join(fresh["incomplete_reasons"]))
    if canonical(fresh) != canonical(report):
        raise ValueError(
            "Inspection differs from replayed geometry, choices or evidence. "
            "Recapture both records with this version before comparing."
        )
    # The same Blender file and target captured by the same build must
    # describe the same source, even across roles, paths or merge decisions.
    target = plan["snapshots"]["base"]["guards"]["mesh_id"]
    if not re.fullmatch("[0-9a-f]{32}", target):
        raise ValueError("Malformed prepared target mesh identity")
    runtime = canonical(report["runtime"])
    for side, source in plan["sources"].items():
        key = source["sha256"], target, runtime
        snapshot = plan["snapshots"][side]
        fingerprint = hashlib.sha256(canonical(snapshot)).digest()
        if captures.setdefault(key, fingerprint) != fingerprint:
            raise ValueError(f"Contradictory {side} snapshot for the same source digest, target and runtime")
    # Face indices are comparable only within this exact prepared ancestor.
    identity = (
        report["source_sha256"]["base"], canonical(plan["snapshots"]["base"]),
        canonical(report["geometry"]["base"]),
    )
    summary = {
        "plan_id": plan["id"],
        "inspection_id": report["id"],
        "runtime": report["runtime"],
        "source_sha256": report["source_sha256"],
        "merged": report["summaries"]["merged"],
    }
    vertices = {v["id"]: v["co"] for v in report["geometry"]["merged"]["vertices"]}
    findings = {tuple(f["faces"]): f["classification"] for f in report["findings"]}
    return identity, summary, vertices, findings, pairs


def compare_inspections(before, after):
    """Return stable IDs, both statuses and changed vertex IDs, never file paths."""
    captures = {}
    ancestor, old, old_vertices, prior, old_kinds = _replay(before, captures)
    current, new, new_vertices, later, new_kinds = _replay(after, captures)
    if ancestor != current:
        raise ValueError("Different prepared ancestor, target or native base tessellation")
    counts = {"removed": 0, "retained": 0, "added": 0}
    changes = []
    for pair in sorted(prior.keys() | later.keys()):
        change = "added" if pair not in prior else "removed" if pair not in later else "retained"
        counts[change] += 1
        # In a complete inspection, pairs absent from the broad phase have
        # disjoint closed boxes in every state. Contacts remain explicit.
        changes.append({
            "faces": list(pair),
            "change": change,
            "before": old_kinds.get(pair, "separated"),
            "after": new_kinds.get(pair, "separated"),
            "before_classification": prior.get(pair),
            "after_classification": later.get(pair),
        })
    return {
        "schema": "polyweft.comparison.v1",
        "scope": (
            "Crossings and coplanar overlaps between distinct represented target faces. "
            "Stored triangles replayed without Blender or source recapture. "
            "A removed interference may still be a contact."
        ),
        "before": old,
        "after": new,
        "changed_merged_vertices": sorted(
            key for key, xyz in old_vertices.items() if new_vertices[key] != xyz
        ),
        "counts": counts,
        "pairs": changes,
    }
