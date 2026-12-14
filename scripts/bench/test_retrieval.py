import hashlib
import tempfile
import unittest
from pathlib import Path

try:
    import numpy as np
except ImportError:
    np = None


@unittest.skipIf(np is None, "needs the optional retrieval dependencies")
class ReviewTests(unittest.TestCase):
    def setUp(self):
        from artist_review import build_pool
        records = [dict(id=str(i), label=str(i//8)) for i in range(16)]
        near = np.abs(np.arange(16)[:, None]-np.arange(16))
        self.cases = build_pool(records, dict(near=near, far=-near))

    def test_excludes_self_and_deduplicates_shared_hits(self):
        from artist_review import score
        self.assertEqual(len(self.cases), 4)
        choices = {}
        for case in self.cases:
            self.assertNotIn(case["query"], case["candidates"])
            self.assertEqual(len(case["candidates"]), len(set(case["candidates"])))
            chosen = case["ranked"]["near"]
            other = case["ranked"]["far"]
            self.assertEqual(set(case["candidates"]), set(chosen + other))
            choices[case["query"]] = chosen
        result = score(self.cases, choices)
        self.assertEqual(result["p10"]["near"], 1)
        self.assertLess(result["p10"]["far"], 1)

    def test_only_explicit_empty_choices_count_as_zero(self):
        from artist_review import score
        answers = {case["query"]: [] for case in self.cases}
        self.assertEqual(score(self.cases, answers)["p10"], {"near": 0, "far": 0})
        first = self.cases[0]
        for bad in (None, [first["query"]], [first["candidates"][0]]*2):
            answers[first["query"]] = bad
            with self.assertRaises(ValueError):
                score(self.cases, answers)
        answers.pop(first["query"])
        with self.assertRaises(ValueError):
            score(self.cases, answers)


@unittest.skipIf(np is None, "needs the optional retrieval dependencies")
class IndexTests(unittest.TestCase):
    def test_disk_results_match_in_memory_with_partial_last_block(self):
        from vector_index import ROW, BLOCK, WIDTH, top_ten
        rows = np.zeros(BLOCK + 13, dtype=ROW)
        rows["vector"][:, 0] = np.arange(len(rows), dtype="float16")
        rows["vector"][-2] = rows["vector"][-1]
        query = np.ones(WIDTH, dtype="float32")
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)/"features"
            rows.tofile(path)
            before = hashlib.sha256(path.read_bytes()).digest()
            expected = np.argsort(-rows["vector"].astype("float32").sum(axis=1), kind="stable")[:10]
            self.assertEqual(top_ten(path, len(rows), query).tolist(), expected.tolist())
            self.assertEqual(before, hashlib.sha256(path.read_bytes()).digest())
            with self.assertRaises(ValueError):
                top_ten(path, len(rows)+1, query)
            rows[-1]["vector"][1] = np.nan
            rows.tofile(path)
            with self.assertRaises(ValueError):
                top_ten(path, len(rows), query)


@unittest.skipIf(np is None, "needs the optional retrieval dependencies")
class RegionalTests(unittest.TestCase):
    def test_local_scaling_recomputes_both_radii_for_the_available_gallery(self):
        from regional_search import LOCAL_NEIGHBORS, locally_scaled_distances

        positions = np.arange(24, dtype=np.float64)**1.2
        distances = np.abs(positions[:, None] - positions[None, :])
        labels = np.repeat(["a", "b", "c"], 8)
        scores = {name: (ranked, missing) for name, ranked, missing in
                  locally_scaled_distances(distances, labels)}
        query, candidate = 6, 8
        for index, available in enumerate((np.arange(24) != query, labels != labels[query])):
            other = available & (np.arange(24) != candidate)
            query_radius = np.sort(distances[query, available])[LOCAL_NEIGHBORS - 1]
            candidate_radius = np.sort(distances[candidate, other])[LOCAL_NEIGHBORS - 1]
            raw = distances[query, candidate]
            self.assertAlmostEqual(scores["local-query"][index][query, candidate], raw / query_radius)
            self.assertAlmostEqual(scores["local-both"][index][query, candidate],
                                   raw / np.sqrt(query_radius * candidate_radius))
        self.assertTrue(np.isinf(scores["local-both"][1][query, labels == labels[query]]).all())

    def test_recomputes_gallery_median_after_removing_relevant_items(self):
        from perception_search import color_then_model
        from regional_search import calibrated_distances

        originals = np.array([
            [0, .01, .40, .50], [.01, 0, .50, .40],
            [.40, .50, 0, .01], [.50, .40, .01, 0],
        ])
        labels = np.array(["a", "a", "b", "b"])
        ranked, missing = calibrated_distances(np.tile(originals, (3, 1)), labels)
        self.assertAlmostEqual(ranked[0, 2], 1)
        self.assertAlmostEqual(missing[0, 2], .40 / .45)
        result = color_then_model(np.ones_like(ranked), ranked, 0, .95, labels,
                                  missing_label_distances=missing)
        self.assertEqual(result["withoutRelated"], len(labels))

    def test_regional_score_accepts_rearranged_regions_but_penalizes_one_match(self):
        from regional_search import distances

        parts = np.eye(7, 320, dtype=np.int8)
        whole = np.ones(1, dtype=np.float16)
        images = [(whole, parts[:4]), (whole, parts[:4][::-1]), (whole, parts[[0, 4, 5, 6]])]
        global_distances, joined, _ = distances(lambda item: item, images, 1)
        np.testing.assert_allclose(global_distances[:, 0], [0, 0, 0])
        np.testing.assert_allclose(joined[:, 0], [0, 0, .375])
