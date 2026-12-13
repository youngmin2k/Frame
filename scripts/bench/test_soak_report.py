import json
import tempfile
import unittest
from pathlib import Path

from soak_report import idle_memory, report


class IdleMemoryTests(unittest.TestCase):
    def test_same_idle_phase_in_ten_minute_buckets_including_missing_roles(self):
        cycles = [{"elapsed": 560000}, {"elapsed": 1170000}]
        samples = [{"elapsed": t, "privateMiB": t, "groupsMiB": {"gpu": 34} if t == 600 else {}}
                   for t in [589, 600, 601, 606, 1200, 1210]]
        windows = idle_memory(cycles, samples)["tenMinuteMedians"]
        self.assertEqual([w["endingMinute"] for w in windows], [10, 20, 30])
        self.assertEqual([w["privateMiB"] for w in windows], [600, 900.5, 1210])
        self.assertEqual([w["groupsMiB"] for w in windows], [{"gpu": 34}, {}, {}])

    def test_aligns_samples_to_cycle_end_even_when_process_started_earlier(self):
        cycles = [{"elapsed": 8000, "at": 50000}]
        samples = [{"elapsed": t - 15, "at": t * 1000, "privateMiB": t, "groupsMiB": {"renderer": t-20}}
                   for t in (49, 79, 80, 95, 96)]
        result = idle_memory(cycles, samples)
        self.assertEqual(result["clock"], "wall")
        self.assertEqual(result["hours"][0]["samples"], 2)
        self.assertEqual(result["hours"][0]["privateMiB"]["median"], 87.5)
        self.assertEqual(result["hours"][0]["groupsMiB"]["renderer"]["median"], 67.5)
        self.assertIsNone(result["deltaMiB"])

    def test_old_logs_ignore_teardown_and_do_not_create_an_extra_hour(self):
        cycles = [{"elapsed": 8000}, {"elapsed": 3608000}]
        samples = [{"elapsed": t, "privateMiB": m}
                   for t, m in [(1, 1), (38, 811.8), (53, 811.8), (3650, 862), (7200.2, 30)]]
        result = idle_memory(cycles, samples)
        self.assertEqual(result["clock"], "approximate")
        self.assertEqual([row["samples"] for row in result["hours"]], [2, 1])
        self.assertEqual(result["deltaMiB"], 50.2)

    def test_duplicate_cycle_or_error_never_passes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "soak.jsonl").write_text(json.dumps(
                dict(elapsed=120, privateMiB=501, cpuSeconds=2)), encoding="utf8")
            for second, middle, completed in [(1, [], False), (2, [{"stage": "error"}], False), (2, [], True)]:
                events = [
                    dict(stage="video", groupMs=750, dropped=1, total=100),
                    dict(stage="cycle", cycles=1, elapsed=8000),
                    dict(stage="video", groupMs=760, dropped=2, total=200),
                    dict(stage="cycle", cycles=second, elapsed=66000),
                    *middle, dict(stage="soak", cycles=2, elapsed=120000), dict(stage="done")]
                (root / "events.jsonl").write_text("\n".join(map(json.dumps, events)), encoding="utf8")
                result = report(root)
                self.assertEqual(result["completed"], completed)
                self.assertEqual(result["dropPercent"], 1)


if __name__ == "__main__":
    unittest.main()
