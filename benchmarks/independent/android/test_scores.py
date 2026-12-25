"""Run with python3 -B benchmarks/independent/android/test_scores.py."""
import json
from pathlib import Path
import tempfile
import unittest

from present import bands, magenta_rows
from summarize import collect, interact_failures, memory_failures, memory_rows, parse


def launch(group, events, done=True):
    data = [json.dumps(event) for event in events]
    if done:
        data.append("DONE")
    return parse(f"I/ReactNativeJS( 35): ListAF 9 rewrite {group} {line}" for line in data)["35"]


def walk():
    return [
        dict(stage="nestedWalk", walk=dict(frames=41, misses=0), settled=dict(first="outer45", top=-79, gap=0),
             expectFirst="outer45", expectTopPx=-79),
        dict(stage="nestedSteps", fields=["i", "gap", "first", "last"],
             steps=[[i, 0, "outer1", "outer5"] for i in range(1, 41)]),
        *[dict(stage="jump", name=name, ok=True, okEnd=True, frames=30, misses=0)
          for name in "index1500 index40 index900 index1880 index0 index1200 index1210 index300 end index1000 offset0".split()],
        dict(stage="end"),
    ]


class Scoring(unittest.TestCase):
    def test_complete_walk(self):
        self.assertEqual(interact_failures(launch("present", walk())), [])

    def test_android_rounding_at_the_leading_edge(self):
        events = walk()
        row = events[4]
        edge = dict(first="bench/899", top=-283, gap=0)
        row.update(ok=False, okEnd=False, end=edge, settled=edge, targetAtEndPx=0, targetPx=0)
        self.assertEqual(interact_failures(launch("present", events)), [])
        for change in [dict(targetPx=None), dict(targetPx=3), dict(settled=dict(edge, first="bench/898")),
                       dict(settled=dict(edge, top=0)), dict(settled=dict(edge, gap=8))]:
            self.assertEqual([k for k, _ in interact_failures(launch("present", [*events[:4], dict(row, **change), *events[5:]]))],
                             ["jump:index900"])

    def test_wrong_target_top_fails_even_when_native_draw_probe_agrees_on_row(self):
        events = walk()
        events[2].update(targetAtEndPx=-7, targetPx=0)
        events[3].update(targetAtEndPx=0, targetPx=None)
        self.assertEqual([key for key, _ in interact_failures(launch("present", events))],
                         ["motionEnd:index1500", "jump:index40"])

    def test_missing_motion_or_completion(self):
        for events, done in [(walk()[:-2], True), (walk(), False), ([], True)]:
            self.assertTrue(interact_failures(launch("present", events, done)))

    def test_per_draw_and_per_step_gaps(self):
        events = walk()
        events[0]["walk"].update(misses=1, worst=52)
        events[1]["steps"][15][1] = 52
        names = [key for key, _ in interact_failures(launch("present", events))]
        self.assertEqual(names, ["nestedWalk", "nestedSteps"])

    def test_motion_end_and_settled_landing_are_separate(self):
        events = walk()
        events[2].update(okEnd=False)
        events[4].update(ok=False, settled={"first": "bench/899"}, misses=1, worst=1479)
        names = [key for key, _ in interact_failures(launch("present", events))]
        self.assertEqual(names, ["motionEnd:index1500", "jump:index900", "jumpFrames:index900"])

    def test_recycled_row_must_show_its_first_item_even_when_offset_reports_zero(self):
        rows = [dict(r=r, first=f"{r}:0", firstX=0, gap=0, x=0) for r in range(86, 89)]
        rows[2].update(first="88:23", firstX=-70.1)
        events = walk() + [dict(stage="nestedRecycle", farRows=rows)]
        self.assertEqual([k for k, _ in interact_failures(launch("present", events))], ["nestedRecycle"])

    def test_latency_requires_a_quiet_interaction_run(self):
        events = walk()
        next(e for e in events if e.get("name") == "index1000")["ms"] = 1430
        run = launch("interact", events)
        for quiet in (False, None, True):
            run["quiet"] = quiet
            checks = [k for k, _ in interact_failures(run)]
            self.assertEqual("jumpTime:index1000" in checks, quiet is True)

    def test_repeat_cost_excludes_the_jump_back_to_the_start(self):
        events = [
            dict(stage="scan", activity=dict(maxMounted=20), heap=dict(hermes_totalAllocatedBytes=41982 * 1024)),
            dict(stage="reset", settled=dict(maxMounted=35), heap=dict(hermes_totalAllocatedBytes=44046 * 1024)),
            dict(stage="repeat", activity=dict(maxMounted=35), heap=dict(hermes_totalAllocatedBytes=75759 * 1024)),
            dict(stage="collected2", nativeAllocated=24840.4, javaUsed=3191.1, pss=96039),
        ]
        rows = dict(memory_rows(launch("feedChat", events)))
        self.assertEqual(rows["reset maxMounted"], 35)
        self.assertEqual(rows["repeat extra mounted vs scan"], 15)
        self.assertEqual(rows["repeat Hermes allocations KiB"], 31713)
        self.assertEqual(rows["collected2 native allocated KiB"], 24840)
        self.assertEqual(rows["collected2 Java used KiB"], 3191)
        self.assertEqual(rows["collected2 pss KiB"], 96039)

        # Older captures include the reset in the interval between the two walks.
        del events[1]
        rows = dict(memory_rows(launch("feedChat", events)))
        self.assertNotIn("repeat Hermes allocations KiB", rows)
        self.assertEqual(rows["repeat extra mounted vs scan"], 15)

    def test_feed_and_chat_have_distinct_required_stages(self):
        events = [dict(stage=name, pss=96000, activity=dict(frames=60, misses=0))
                  for name in "warm chatMount prepend stream chatUnmount idle0s idle2s idle5s idle10s".split()]
        events[1].update(renders=12, settled=dict(maxMounted=12))
        for entry, renders in zip(events[2:4], (2, 72)):
            entry["renders"] = renders
            entry["activity"]["maxMounted"] = 15
        events[3]["settled"] = dict(last="bench/10007/44", bottom=1)
        self.assertEqual(memory_failures(launch("chatOnly", events)), [])
        self.assertTrue(memory_failures(launch("feedChat", events)))
        events[2]["renders"] = 22
        events[2]["activity"]["maxMounted"] = 24
        self.assertEqual([k for k, _ in memory_failures(launch("chatOnly", events))],
                         ["prependRenders", "prependMounted"])
        events[2]["renders"] = 2
        events[2]["activity"]["maxMounted"] = 15
        events[3]["settled"]["bottom"] = 29
        self.assertEqual([k for k, _ in memory_failures(launch("chatOnly", events))], ["stream"])

    def test_missing_kept_launch(self):
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "session.logcat").write_text("I/ReactNativeJS(35): ListAF 9 rewrite interact DONE")
            Path(folder, "launches.json").write_text('[{"pid":"40","role":"keep0"}]')
            with self.assertRaises(ValueError):
                collect([folder])

    def test_video_requires_contiguous_magenta_rows(self):
        color = bytes([255, 0, 255]) * 6
        white = bytes([255, 255, 255]) * 6
        counts = magenta_rows(color + white + color * 3 + white, 6, 6)
        self.assertEqual(bands(counts, 2), (3, 2))


if __name__ == "__main__":
    unittest.main()
