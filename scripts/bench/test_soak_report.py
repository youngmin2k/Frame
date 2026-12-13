import json
import tempfile
import unittest
from pathlib import Path

from soak_report import idle_memory, preceding_gpu_load, report, startup_metrics


class PreviousLoadTests(unittest.TestCase):
    def test_bucket_by_previous_idle_load_not_playback_and_keep_unmatched(self):
        events = [dict(at=i*60000, groupMs=100*i, dropped=i, total=100) for i in range(5)]
        cycles = [dict(at=e["at"]+1000) for e in events]
        usage = [dict(at=t, systemGpuPercent=load) for t, load in
                 [(30999, 99), (31000, 22), (46000, 36), (46001, 99), (60000, 85),
                  (95000, 30), (155000, 60), (240000, 1)]]
        result = preceding_gpu_load(events, cycles, usage)
        self.assertEqual(result["unmatched"], 2)
        for i, key in enumerate(("below30", "30to59", "atLeast60"), 1):
            row = result["groups"][key]
            self.assertEqual(row["cycles"], 1)
            self.assertEqual(row["groupMs"]["median"], 100*i)
            self.assertEqual(row["dropPercent"], i)

    def test_missing_gpu_or_wall_clock_is_not_low_load(self):
        self.assertIsNone(preceding_gpu_load([], [], [dict(at=1), dict(systemGpuPercent=0)]))


class StartupTests(unittest.TestCase):
    def test_groups_count_cycles_not_scheduler_ticks(self):
        normal = dict(conserveVideo=False, slowdownMs=0)
        brief = dict(normal, highDropRate=True)
        held = dict(normal, slowdownMs=900)
        saver = dict(held, conserveVideo=True)

        def event(ms, samples):
            return dict(groupMs=ms, budgets=samples, startupDropped=2, startupTotal=50,
                        dropped=0, total=900)

        result = startup_metrics([event(710, [normal]), event(880, [brief, normal]),
                                  event(1500, [brief, held, held]), event(1800, [saver, held]),
                                  dict(groupMs=300)])
        self.assertEqual(result["cycles"], 4)
        self.assertEqual(result["dropPercent"], 4)
        for group, expected in zip(("normal", "brief", "held", "saver"), (710, 880, 1500, 1800)):
            self.assertEqual(result["groups"][group]["cycles"], 1)
            self.assertEqual(result["groups"][group]["groupMs"]["median"], expected)

    def test_old_logs_do_not_claim_zero_drops(self):
        self.assertIsNone(startup_metrics([dict(groupMs=1500, dropped=0, total=1200)]))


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
