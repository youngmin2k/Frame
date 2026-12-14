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
