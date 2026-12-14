import unittest

from gpu_engines import attributed_engines, summarize


class GpuEngineTests(unittest.TestCase):
    def test_filters_processes_and_keeps_physical_engines_separate(self):
        counters = [
            ("pid_4_luid_0x00000000_0x000012ab_phys_0_eng_1_engtype_VideoDecode", 94),
            ("pid_8_luid_0x00000000_0x000012ab_phys_0_eng_1_engtype_VideoDecode", 7),
            ("pid_9_luid_0x00000000_0x000012AB_phys_0_eng_1_engtype_videodecode", 6),
            ("pid_8_luid_0x00000000_0x000012ab_phys_0_eng_5_engtype_VideoDecode", 3),
            ("pid_9_luid_0x00000000_0x000012ab_phys_1_eng_1_engtype_VideoDecode", 2),
            ("pid_9_luid_0x00000000_0x000012ab_phys_0_eng_9_engtype_3D", 0),
        ]
        result = attributed_engines(counters, {8, 9})
        self.assertEqual(result["ownedCounters"], 5)
        self.assertEqual([(row["physical"], row["engine"], row["busyPercent"])
                          for row in result["engines"]], [(0, 1, 13), (0, 5, 3), (1, 1, 2)])

    def test_only_intervals_inside_steady_playback_count_as_evidence(self):
        decode = dict(luid="00000000:000012ab", physical=0, engine=1, kind="videodecode", busyPercent=10)
        samples = [
            dict(fromAt=95, at=105, ownedCounters=1, engines=[dict(decode, busyPercent=90)]),
            dict(fromAt=105, at=115, ownedCounters=2, engines=[decode]),
            dict(fromAt=115, at=125, ownedCounters=2, engines=[]),
            dict(fromAt=126, at=134, ownedCounters=0, engines=[]),
            dict(fromAt=135, at=145, ownedCounters=1, engines=[dict(decode, busyPercent=80)]),
        ]
        report = summarize(samples, [(100, 140), (200, 220)])
        self.assertEqual(report["samples"], 5)
        self.assertEqual(report["steadySamples"], 3)
        self.assertEqual(report["steadyOwnedSamples"], 2)
        self.assertEqual(report["coveredWindows"], 1)
        self.assertEqual(report["steadyEngines"],
                         [dict(luid=decode["luid"], physical=0, engine=1, kind="videodecode",
                               activeSamples=1, peakPercent=10)])
