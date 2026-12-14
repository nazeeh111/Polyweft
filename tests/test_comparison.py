"""Changes in represented interference, without launching Blender."""
import copy
import hashlib
from pathlib import Path
import tempfile
import unittest

from polyweft.comparison import compare_inspections
from polyweft.core import build_plan, canonical, load_json_file
from polyweft.interference import STATES, inspect_surfaces

CASES = Path(__file__).resolve().parents[1] / "docs/presentation"
CROSSING = CASES / "crossing-inspection.json"
REVISED = CASES / "revised-inspection.json"


def quad(second, *, tip=-1, source="a", limits=None):
    # A thin vertical triangle crosses only the upper part of the square.
    # Counting two triangles alone can miss the whole intersection.
    xyz = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
           [0.4, 0.85, -1], [0.6, 0.85, 1], [0.4, 0.9, 1]]
    faces = [[1, 2, 3, 4], [5, 6, 7]]
    base = {
        "name": "quad",
        "vertices": [{"id": i, "co": co} for i, co in enumerate(xyz, 1)],
        "faces": faces, "uv_layers": {}, "material_values": {},
        "guards": {"mesh_id": "test", "corner_order": list(range(1, 8)), "faces": faces},
        "observed": {},
    }
    right = copy.deepcopy(base)
    right["vertices"][4]["co"][2] = tip
    sources = {side: {"path": side + ".blend", "sha256": source * 64}
               for side in ("base", "left", "right")}
    sources["right"]["sha256"] = hashlib.sha256(canonical(right)).hexdigest()
    plan = build_plan(sources, base, base, right)
    triangles = [{"face": i // 2, "vertices": t, "corners": t}
                 for i, t in enumerate(([1, 2, 3], second, [5, 6, 7]))]
    geometry = {
        state: {"vertices": (base if state in {"base", "left"} else right)["vertices"],
                "faces": faces, "triangles": triangles, "complete": True, "triangle_count": 3}
        for state in STATES
    }
    return plan, inspect_surfaces(
        plan, None, geometry, {"version": "synthetic", "build_hash": "none"}, limits
    )


def bundle(folder, name, plan, report):
    path = Path(folder) / name
    path.mkdir()
    (path / "plan.json").write_bytes(canonical(plan))
    (path / "inspection.json").write_bytes(canonical(report))
    return path


class ComparisonTests(unittest.TestCase):
    def test_no_complete_negative_from_missing_or_repeated_surface(self):
        _, report = quad([1, 3, 4])
        self.assertEqual(report["summaries"]["merged"]["crossings"], 1)
        for second in ([1, 2, 4], [2, 3, 1], [1, 4, 3]):
            with self.subTest(second=second), self.assertRaisesRegex(ValueError, "native|tessellation"):
                quad(second)

    def test_real_branch_revision_and_reverse(self):
        comparison = compare_inspections(CROSSING, REVISED)
        self.assertEqual(comparison["counts"], {"removed": 20, "added": 0, "retained": 0})
        self.assertEqual(comparison["changed_merged_vertices"], list(range(9, 17)))
        reverse = compare_inspections(REVISED, CROSSING)
        self.assertEqual(reverse["counts"]["added"], 20)
        self.assertEqual([p["faces"] for p in comparison["pairs"]],
                         [p["faces"] for p in reverse["pairs"]])
        for pair in comparison["pairs"]:
            self.assertEqual(pair["before"], "crossing")
            self.assertEqual(pair["before_classification"], "merge-only")
            self.assertEqual(pair["after"], "separated")

    def test_contact_is_not_reported_as_separation(self):
        with tempfile.TemporaryDirectory() as folder:
            crossing = bundle(folder, "crossing", *quad([1, 3, 4]))
            touching = bundle(folder, "touch", *quad([1, 3, 4], tip=0))
            self.assertEqual(compare_inspections(crossing, crossing)["counts"]["retained"], 1)
            removed = compare_inspections(crossing, touching)
            self.assertEqual(removed["counts"]["removed"], 1)
            self.assertEqual(removed["pairs"][0]["after"], "contact")

    def test_different_source_and_incomplete_work_refused(self):
        with tempfile.TemporaryDirectory() as folder:
            a = bundle(folder, "a", *quad([1, 3, 4]))
            b = bundle(folder, "b", *quad([1, 3, 4], source="b"))
            with self.assertRaisesRegex(ValueError, "ancestor"):
                compare_inspections(a, b)
            c = bundle(folder, "c", *quad([1, 3, 4], limits={"max_exact_tests": 1}))
            with self.assertRaisesRegex(ValueError, "Incomplete"):
                compare_inspections(c, a)

    def test_rehashed_but_unreproduced_evidence_is_refused(self):
        with tempfile.TemporaryDirectory() as folder:
            plan, report = quad([1, 3, 4])
            good = bundle(folder, "original", plan, report)
            report["findings"][0]["history"]["merged"]["witnesses"][0]["points"][0][0] = "9"
            report.pop("id")
            report["id"] = hashlib.sha256(canonical(report)).hexdigest()
            bad = bundle(folder, "changed", plan, report)
            with self.assertRaisesRegex(ValueError, "differs from replayed"):
                compare_inspections(bad, good)
            self.assertNotEqual(load_json_file(good / "inspection.json")["id"], report["id"])
