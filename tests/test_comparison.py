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
        "guards": {"mesh_id": "a" * 32, "corner_order": list(range(1, 8)), "faces": faces},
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


def aligned(*, split13, x=1, edge=False, fold=False):
    """An exact intersection runs along the 1–3 diagonal or the 1–2 edge."""
    template, report = quad([1, 3, 4])
    square = copy.deepcopy(template["snapshots"]["base"])
    for v, (a, z) in zip(square["vertices"][4:], [(0.25, -1), (0.75, 1), (0.25, 1)]):
        v["co"] = [a, 0 if edge else a, z]
    right = copy.deepcopy(square)
    right["vertices"][2]["co"] = [x, x, 0]
    if fold:
        # The triangle 1,2,3 is unchanged. Its neighbor tilts away from its plane.
        right["vertices"][3]["co"][2] = 1
    snapshots = dict(base=square, left=square, right=right)
    sources = {
        k: {"path": k + ".blend", "sha256": hashlib.sha256(canonical(v)).hexdigest()}
        for k, v in snapshots.items()
    }
    plan = build_plan(sources, **snapshots)
    geometry = {}
    for state in STATES:
        surface = geometry[state] = copy.deepcopy(report["geometry"][state])
        surface["vertices"] = (square if state in ("base", "left") else right)["vertices"]
        if not split13 and state in ("right", "merged"):
            surface["triangles"][:2] = [
                {"face": 0, "vertices": ids, "corners": ids} for ids in ([1, 2, 4], [2, 3, 4])
            ]
    return plan, inspect_surfaces(plan, None, geometry, report["runtime"])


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

    def test_planar_crossing_survives_diagonal_change_and_true_boundary_stays_contact(self):
        with tempfile.TemporaryDirectory() as folder:
            before = bundle(folder, "split24", *aligned(split13=False, x=1.125))
            after = bundle(folder, "split13", *aligned(split13=True, x=0.875))
            comparison = compare_inspections(before, after)
            self.assertEqual(comparison["changed_merged_vertices"], [3])
            self.assertEqual(comparison["counts"], {"added": 0, "retained": 1, "removed": 0})
            self.assertEqual(comparison["pairs"][0]["after"], "crossing")
        for split13 in (False, True):
            _, crossing = aligned(split13=split13)
            merged = crossing["findings"][0]["history"]["merged"]
            self.assertEqual(merged["kind"], "crossing")
            self.assertEqual(crossing["work"]["exact_tests"], 8)
            self.assertTrue(any(
                witness["points"] == [["1/4", "1/4", "0"], ["1/2", "1/2", "0"]]
                for witness in merged["witnesses"]
            ))
            _, touch = aligned(split13=split13, edge=True)
            self.assertEqual(touch["summaries"]["merged"]["contacts"], 1)
            self.assertEqual(touch["findings"], [])

    def test_cache_does_not_promote_folded_diagonals_to_flat_crossings(self):
        _, report = aligned(split13=True, fold=True)
        self.assertEqual(report["summaries"]["base"]["crossings"], 1)
        self.assertEqual(report["summaries"]["merged"]["contacts"], 1)
        self.assertEqual(report["findings"], [])

    def test_rebuilt_plan_cannot_override_target_face_or_vertex_identities(self):
        for kind in ("faces", "identity", "vertex order"):
            original = load_json_file(CASES / "revised-plan.json")
            report = load_json_file(REVISED)
            snapshots = original["snapshots"]
            if kind == "faces":
                snapshots["right"]["faces"].reverse()
            elif kind == "identity":
                for snapshot in snapshots.values():
                    snapshot["guards"].pop("mesh_id")
            else:
                for snapshot in snapshots.values():
                    snapshot["guards"]["vertex_order"].reverse()
            rebuilt = build_plan(original["sources"], **snapshots)
            with self.subTest(kind=kind), self.assertRaisesRegex(ValueError, "identity|topology"):
                inspect_surfaces(rebuilt, None, report["geometry"], report["runtime"])

    def test_repeated_source_binds_capture_even_if_paths_move_or_roles_change(self):
        with tempfile.TemporaryDirectory() as folder:
            original = load_json_file(CASES / "crossing-plan.json")
            original["sources"]["right"]["path"] = "other/place.blend"
            moved = bundle(folder, "moved", original, load_json_file(CROSSING))
            self.assertEqual(compare_inspections(CROSSING, moved)["counts"]["retained"], 20)
            for side in ("right", "left"):
                p = load_json_file(CASES / "revised-plan.json")
                p["sources"]["right"]["sha256"] = original["sources"][side]["sha256"]
                rebuilt = build_plan(p["sources"], **p["snapshots"])
                r = load_json_file(REVISED)
                report = inspect_surfaces(rebuilt, None, r["geometry"], r["runtime"])
                changed = bundle(folder, side, rebuilt, report)
                with self.subTest(role=side), self.assertRaisesRegex(ValueError, "source digest"):
                    compare_inspections(CROSSING, changed)

    def test_different_decisions_can_compare_the_same_three_sources(self):
        plan, report = quad([1, 3, 4], tip=0)
        snapshots = {side: copy.deepcopy(s) for side, s in plan["snapshots"].items()}
        snapshots["left"]["vertices"][4]["co"][2] = -2
        plan["sources"]["left"]["sha256"] = "d" * 64
        plan = build_plan(plan["sources"], **snapshots)
        with tempfile.TemporaryDirectory() as folder:
            paths = []
            for chosen in ("left", "right"):
                geometry = {side: copy.deepcopy(g) for side, g in report["geometry"].items()}
                geometry["left"]["vertices"] = snapshots["left"]["vertices"]
                geometry["merged"]["vertices"] = snapshots[chosen]["vertices"]
                choices = {"schema": "polyweft.decisions.v1", "plan_id": plan["id"],
                           "choices": {"vertex:5": chosen}}
                r = inspect_surfaces(plan, choices, geometry, report["runtime"])
                paths.append(bundle(folder, chosen, plan, r))
            result = compare_inspections(*paths)
            self.assertEqual(result["counts"]["removed"], 1)
            self.assertEqual(result["pairs"][0]["after"], "contact")

    def test_flat_diamonds_cross_along_two_interior_diagonals(self):
        xyz = [(-1, 0, 0), (0, 1, 0), (1, 0, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)]
        vertices = [{"id": i, "co": list(point)} for i, point in enumerate(xyz, 1)]
        faces = [[1, 2, 3, 4], [1, 5, 3, 6]]
        snapshot = {
            "name": "diamonds", "vertices": vertices, "faces": faces, "observed": {},
            "guards": {"mesh_id": "0" * 32, "corner_order": list(range(1, 9)), "faces": faces},
            "uv_layers": {}, "material_values": {},
        }
        sources = {k: {"sha256": "a" * 64, "path": "example.blend"} for k in STATES[:3]}
        p = build_plan(sources, snapshot, snapshot, snapshot)
        triangles = [
            {"face": i // 2, "vertices": ids, "corners": corners}
            for i, (ids, corners) in enumerate([
                ([1, 2, 3], [1, 2, 3]), ([1, 3, 4], [1, 3, 4]),
                ([1, 5, 3], [5, 6, 7]), ([1, 3, 6], [5, 7, 8]),
            ])
        ]
        geometry = {
            k: {"vertices": vertices, "faces": faces, "triangles": triangles,
                "complete": True, "triangle_count": 4} for k in STATES
        }
        r = inspect_surfaces(p, None, geometry, {"version": "synthetic", "build_hash": "none"})
        self.assertTrue(r["complete"])
        self.assertEqual(r["work"]["exact_tests"], 16)
        for state in STATES:
            self.assertEqual(r["summaries"][state]["crossings"], 1)
            witnesses = r["findings"][0]["history"][state]["witnesses"]
            self.assertEqual(len(witnesses), 4)
            self.assertEqual({w["kind"] for w in witnesses}, {"crossing"})
